// ============================================================================
// Adaptador do Journal para o Motor
// ============================================================================

import {
  createJournal,
  DurableJournal,
  JournalEntry,
} from '../../../laboratorios/motor-novo/journal.js';
import {
  MotorEvent,
  MotorEventType,
  IDEMPOTENCY_SCOPES,
  IDEMPOTENCY_KEYS,
  MotorMetrics,
  ReplayResult,
  TrimResult,
  MotorJournalOptions,
  EventPayloadMap as EventPayloadMapType,
} from './types.js';

export { MotorEventType, BaseJournalOptions, MotorMetrics, ReplayResult, TrimResult, MotorJournalOptions } from './types.js';

// Payloads tipados por tipo de evento
export type EventPayloadMap = EventPayloadMapType;

const DEFAULT_TRIM_INTERVAL_MS = 60 * 60 * 1000; // 1 hora
const DEFAULT_METRICS_INTERVAL_MS = 30 * 1000;   // 30 segundos
const LATENCY_SAMPLES_MAX = 1000;

export class MotorJournal {
  private journal!: DurableJournal<MotorEvent>;
  private options: Required<MotorJournalOptions>;
  private trimTimer?: ReturnType<typeof setInterval>;
  private metricsTimer?: ReturnType<typeof setInterval>;
  private latencySamples: number[] = [];
  private lastReplayAt?: string;
  private isClosed = false;

  // Callbacks para replay
  private replayHandlers = new Map<MotorEventType, (payload: unknown) => Promise<void>>();

  constructor(options: MotorJournalOptions) {
    this.options = {
      directory: options.directory,
      maxFileSize: options.maxFileSize ?? 10 * 1024 * 1024,
      maxFiles: options.maxFiles ?? 10,
      retentionMs: options.retentionMs ?? 7 * 24 * 60 * 60 * 1000,
      fsync: options.fsync ?? true,
      trimIntervalMs: options.trimIntervalMs ?? DEFAULT_TRIM_INTERVAL_MS,
      metricsIntervalMs: options.metricsIntervalMs ?? DEFAULT_METRICS_INTERVAL_MS,
    };
  }

  async open(): Promise<void> {
    this.journal = createJournal<MotorEvent>({
      directory: this.options.directory,
      maxBytes: this.options.maxFileSize,
      maxAgeMs: this.options.retentionMs,
      preserveSegments: true,
      maxTotalBytes: this.options.maxFileSize * this.options.maxFiles,
      sync: this.options.fsync,
    });

    // Iniciar trim periódico
    this.trimTimer = setInterval(() => this.trim().catch(console.error), this.options.trimIntervalMs);
    this.trimTimer.unref?.();

    // Iniciar coleta de métricas
    this.metricsTimer = setInterval(() => this.collectMetrics(), this.options.metricsIntervalMs);
    this.metricsTimer.unref?.();
  }

  // ============================================================================
  // Registro de handlers de replay
  // ============================================================================

  registerReplayHandler<K extends MotorEventType>(
    type: K,
    handler: (payload: EventPayloadMap[K]) => Promise<void>
  ): void {
    this.replayHandlers.set(type, handler as (payload: unknown) => Promise<void>);
  }

  // ============================================================================
  // Write-ahead append (scope+key são metadados; não descartam transições recorrentes)
  // ============================================================================

  async append<K extends MotorEventType>(
    type: K,
    payload: EventPayloadMap[K],
    meta?: Record<string, unknown>
  ): Promise<string> {
    const scope = this.getScope(type, payload);
    const key = this.getKey(type, payload);

    const start = performance.now();
    const id = await this.journal.append({
      scope,
      key,
      payload: { type, scope, key, payload, meta },
    });
    this.recordLatency(performance.now() - start);
    return id;
  }

  private getScope(type: MotorEventType, payload: unknown): string {
    // Extrair ID do payload baseado no tipo
    const p = payload as Record<string, unknown>;

    if (type.startsWith('conversa.')) return IDEMPOTENCY_SCOPES.conversa(p.id as string);
    if (type.startsWith('mensagem.')) return IDEMPOTENCY_SCOPES.mensagem(p.id as string);
    if (type.startsWith('contato.')) return IDEMPOTENCY_SCOPES.contato(p.id as string);
    if (type.startsWith('chip.')) return IDEMPOTENCY_SCOPES.chip(p.id as string);
    if (type.startsWith('sessao.')) return IDEMPOTENCY_SCOPES.sessao(p.id as string);

    throw new Error(`Tipo de evento desconhecido: ${type}`);
  }

  private getKey(type: MotorEventType, payload: unknown): string {
    const p = payload as Record<string, unknown>;

    switch (type) {
      case 'conversa.criada':
        return IDEMPOTENCY_KEYS.conversa.criar;
      case 'conversa.atualizada':
        return IDEMPOTENCY_KEYS.conversa.atualizar(p.version as number ?? 1);
      case 'conversa.fechada':
        return IDEMPOTENCY_KEYS.conversa.fechar;
      case 'conversa.arquivada':
        return IDEMPOTENCY_KEYS.conversa.arquivar((p as EventPayloadMap['conversa.arquivada']).arquivado);

      case 'mensagem.criada':
        return IDEMPOTENCY_KEYS.mensagem.criar;
      case 'mensagem.atualizada':
        return IDEMPOTENCY_KEYS.mensagem.atualizarStatus(p.status as string);
      case 'mensagem.enviada':
        return `enviada:${p.messageId}`;

      case 'contato.criado':
        return IDEMPOTENCY_KEYS.contato.criar;
      case 'contato.atualizado':
        return IDEMPOTENCY_KEYS.contato.atualizar(p.version as number ?? 1);

      case 'chip.criado':
        return IDEMPOTENCY_KEYS.chip.criar;
      case 'chip.atualizado':
        return IDEMPOTENCY_KEYS.chip.atualizarStatus(p.status as string);
      case 'chip.conectado':
        return `conectado:${p.sessaoId}`;
      case 'chip.desconectado':
        return 'desconectado';

      case 'sessao.iniciada':
        return IDEMPOTENCY_KEYS.sessao.iniciar;
      case 'sessao.qr_code':
        return IDEMPOTENCY_KEYS.sessao.qrCode;
      case 'sessao.conectada':
        return IDEMPOTENCY_KEYS.sessao.conectar;
      case 'sessao.desconectada':
        return IDEMPOTENCY_KEYS.sessao.desconectar;
      case 'sessao.erro':
        return IDEMPOTENCY_KEYS.sessao.erro((payload as EventPayloadMap['sessao.erro']).erro);

      default:
        return 'default';
    }
  }

  // ============================================================================
  // Replay no boot
  // ============================================================================

  async replay(): Promise<ReplayResult> {
    const start = performance.now();
    let processed = 0;
    let skipped = 0;
    let errors = 0;

    const handler = async (entry: JournalEntry<MotorEvent>): Promise<void> => {
      const motorEvent = entry.payload;
      const replayHandler = this.replayHandlers.get(motorEvent.type);
      if (!replayHandler) {
        skipped++;
        return;
      }
      try {
        await replayHandler(motorEvent.payload);
        processed++;
      } catch {
        // Uma entrada com falha não impede o replay das seguintes.
        errors++;
      }
    };

    // O replay do journal é um gerador assíncrono: precisa ser consumido até o fim.
    for await (const _entry of this.journal.replay(handler)) {
      // handler já aplicou o evento
    }

    this.lastReplayAt = new Date().toISOString();
    // Mantém compatibilidade com a métrica de duração sem expandir a API pública.
    void (performance.now() - start);
    return { processed, skipped, errors };
  }

  // ============================================================================
  // Trim e métricas
  // ============================================================================

  async trim(_maxBytes?: number): Promise<TrimResult> {
    const antes = this.journal.getManifest();
    const removedBytes = await this.journal.trim();
    const depois = this.journal.getManifest();

    return {
      removedFiles: Math.max(0, antes.segments.length - depois.segments.length),
      removedBytes,
      remainingFiles: depois.segments.length,
      remainingBytes: depois.totalBytes,
    };
  }

  private async collectMetrics(): Promise<void> {
    // Métricas são coletadas sob demanda via getMetrics()
  }

  private recordLatency(latencyMs: number): void {
    this.latencySamples.push(latencyMs);
    if (this.latencySamples.length > LATENCY_SAMPLES_MAX) {
      this.latencySamples.shift();
    }
  }

  getMetrics(): MotorMetrics {
    const sorted = [...this.latencySamples].sort((a, b) => a - b);
    const count = sorted.length;

    const percentile = (p: number): number => {
      if (count === 0) return 0;
      const idx = Math.min(count - 1, Math.ceil(p / 100 * count) - 1);
      return sorted[idx];
    };

    const manifest = this.journal.getManifest();

    return {
      appendLatencyMs: {
        min: sorted[0] ?? 0,
        max: sorted[count - 1] ?? 0,
        avg: count > 0 ? sorted.reduce((a, b) => a + b, 0) / count : 0,
        count,
        p50: percentile(50),
        p95: percentile(95),
        p99: percentile(99),
      },
      journalSizeBytes: manifest.totalBytes,
      journalFileCount: manifest.segments.length,
      lastReplayAt: this.lastReplayAt,
    };
  }

  // ============================================================================
  // Lifecycle
  // ============================================================================

  async close(): Promise<void> {
    if (this.isClosed) return;
    this.isClosed = true;

    if (this.trimTimer) clearInterval(this.trimTimer);
    if (this.metricsTimer) clearInterval(this.metricsTimer);

    await this.journal.close();
  }

  // Expor journal interno para casos avançados (ex: testes)
  getJournal(): DurableJournal<MotorEvent> {
    return this.journal;
  }
}

export class IdempotencyError extends Error {
  constructor(
    public readonly scope: string,
    public readonly key: string,
    public readonly originalError?: Error
  ) {
    super(`Idempotency conflict: scope="${scope}" key="${key}"`);
    this.name = 'IdempotencyError';
  }
}

export async function createMotorJournal(options: MotorJournalOptions): Promise<MotorJournal> {
  const journal = new MotorJournal(options);
  await journal.open();
  return journal;
}
