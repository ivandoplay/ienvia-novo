// ============================================================================
// Motor Principal - Ienvia
// ============================================================================

import { EventEmitter } from 'node:events';
import { MotorJournal, EventPayloadMap } from './journal-adapter.js';
import {
  Conversa,
  Mensagem,
  Contato,
  Chip,
  Sessao,
  MotorMetrics,
  ReplayResult,
  BaseJournalOptions,
} from './types.js';

// Estado em memória (reconstruído via replay)
export interface MotorState {
  conversas: Map<string, Conversa>;
  mensagens: Map<string, Mensagem>;
  contatos: Map<string, Contato>;
  chips: Map<string, Chip>;
  sessoes: Map<string, Sessao>;
}

export interface MotorOptions extends BaseJournalOptions {
  // Opções do motor
  autoReplay?: boolean;           // Replay automático no boot (default: true)
  persistIntervalMs?: number;     // Intervalo de persistência forçada (default: 5min)
  trimIntervalMs?: number;
  metricsIntervalMs?: number;
}

export class Motor extends EventEmitter {
  private journal: MotorJournal;
  private options: Required<MotorOptions>;
  private state: MotorState;
  private persistTimer?: ReturnType<typeof setInterval>;
  private isInitialized = false;

  constructor(options: MotorOptions) {
    super();
    this.options = {
      directory: options.directory,
      maxFileSize: options.maxFileSize ?? 10 * 1024 * 1024,
      maxFiles: options.maxFiles ?? 10,
      retentionMs: options.retentionMs ?? 7 * 24 * 60 * 60 * 1000,
      fsync: options.fsync ?? true,
      trimIntervalMs: options.trimIntervalMs ?? 60 * 60 * 1000,
      metricsIntervalMs: options.metricsIntervalMs ?? 30 * 1000,
      autoReplay: options.autoReplay ?? true,
      persistIntervalMs: options.persistIntervalMs ?? 5 * 60 * 1000,
    };

    this.state = {
      conversas: new Map(),
      mensagens: new Map(),
      contatos: new Map(),
      chips: new Map(),
      sessoes: new Map(),
    };

    this.journal = new MotorJournal({
      directory: this.options.directory,
      maxFileSize: this.options.maxFileSize,
      maxFiles: this.options.maxFiles,
      retentionMs: this.options.retentionMs,
      fsync: this.options.fsync,
      trimIntervalMs: this.options.trimIntervalMs,
      metricsIntervalMs: this.options.metricsIntervalMs,
    });

    this.registerReplayHandlers();
  }

  // ============================================================================
  // Inicialização
  // ============================================================================

  async initialize(): Promise<ReplayResult | null> {
    if (this.isInitialized) {
      throw new Error('Motor já inicializado');
    }

    await this.journal.open();

    let replayResult: ReplayResult | null = null;
    if (this.options.autoReplay) {
      replayResult = await this.journal.replay();
    }

    // Iniciar persistência periódica (flush de métricas, etc)
    this.persistTimer = setInterval(() => this.persist(), this.options.persistIntervalMs);
    this.persistTimer.unref?.();

    this.isInitialized = true;
    this.emit('ready', { replayResult });

    return replayResult;
  }

  // ============================================================================
  // Registro de handlers de replay
  // ============================================================================

  private registerReplayHandlers(): void {
    this.journal.registerReplayHandler('conversa.criada', this.onConveraCriada.bind(this));
    this.journal.registerReplayHandler('conversa.atualizada', this.onConversaAtualizada.bind(this));
    this.journal.registerReplayHandler('conversa.fechada', this.onConversaFechada.bind(this));
    this.journal.registerReplayHandler('conversa.arquivada', this.onConversaArquivada.bind(this));
    this.journal.registerReplayHandler('mensagem.criada', this.onMensagemCriada.bind(this));
    this.journal.registerReplayHandler('mensagem.atualizada', this.onMensagemAtualizada.bind(this));
    this.journal.registerReplayHandler('mensagem.enviada', this.onMensagemEnviada.bind(this));
    this.journal.registerReplayHandler('contato.criado', this.onContatoCriado.bind(this));
    this.journal.registerReplayHandler('contato.atualizado', this.onContatoAtualizado.bind(this));
    this.journal.registerReplayHandler('chip.criado', this.onChipCriado.bind(this));
    this.journal.registerReplayHandler('chip.atualizado', this.onChipAtualizado.bind(this));
    this.journal.registerReplayHandler('chip.conectado', this.onChipConectado.bind(this));
    this.journal.registerReplayHandler('chip.desconectado', this.onChipDesconectado.bind(this));
    this.journal.registerReplayHandler('sessao.iniciada', this.onSessaoIniciada.bind(this));
    this.journal.registerReplayHandler('sessao.qr_code', this.onSessaoQrCode.bind(this));
    this.journal.registerReplayHandler('sessao.conectada', this.onSessaoConectada.bind(this));
    this.journal.registerReplayHandler('sessao.desconectada', this.onSessaoDesconectada.bind(this));
    this.journal.registerReplayHandler('sessao.erro', this.onSessaoErro.bind(this));
  }

  // ============================================================================
  // Handlers de replay (reconstroem estado em memória)
  // ============================================================================

  private async onConveraCriada(payload: EventPayloadMap['conversa.criada']): Promise<void> {
    this.state.conversas.set(payload.id, payload);
    this.emit('conversa:criada', payload);
  }

  private async onConversaAtualizada(payload: EventPayloadMap['conversa.atualizada']): Promise<void> {
    const existing = this.state.conversas.get(payload.id);
    if (existing) {
      const updated = { ...existing, ...payload };
      this.state.conversas.set(payload.id, updated);
      this.emit('conversa:atualizada', updated);
    }
  }

  private async onConversaFechada(payload: EventPayloadMap['conversa.fechada']): Promise<void> {
    const existing = this.state.conversas.get(payload.id);
    if (existing) {
      existing.status = 'fechada';
      this.emit('conversa:fechada', existing);
    }
  }

  private async onConversaArquivada(payload: EventPayloadMap['conversa.arquivada']): Promise<void> {
    const existing = this.state.conversas.get(payload.id);
    if (existing) {
      existing.status = payload.arquivado ? 'arquivada' : 'aberta';
      this.emit('conversa:arquivada', { ...existing, arquivado: payload.arquivado, arquivadoAt: payload.arquivadoAt });
    }
  }

  private async onMensagemCriada(payload: EventPayloadMap['mensagem.criada']): Promise<void> {
    this.state.mensagens.set(payload.id, payload);
    this.emit('mensagem:criada', payload);
  }

  private async onMensagemAtualizada(payload: EventPayloadMap['mensagem.atualizada']): Promise<void> {
    const existing = this.state.mensagens.get(payload.id);
    if (existing) {
      const updated = { ...existing, ...payload };
      this.state.mensagens.set(payload.id, updated);
      this.emit('mensagem:atualizada', updated);
    }
  }

  private async onMensagemEnviada(payload: EventPayloadMap['mensagem.enviada']): Promise<void> {
    const existing = this.state.mensagens.get(payload.id);
    if (existing) {
      existing.status = 'enviada';
      (existing as unknown as Record<string, unknown>).messageId = payload.messageId;
      existing.timestamp = payload.timestamp;
      this.emit('mensagem:enviada', existing);
    }
  }

  private async onContatoCriado(payload: EventPayloadMap['contato.criado']): Promise<void> {
    this.state.contatos.set(payload.id, payload);
    this.emit('contato:criado', payload);
  }

  private async onContatoAtualizado(payload: EventPayloadMap['contato.atualizado']): Promise<void> {
    const existing = this.state.contatos.get(payload.id);
    if (existing) {
      const updated = { ...existing, ...payload };
      this.state.contatos.set(payload.id, updated);
      this.emit('contato:atualizado', updated);
    }
  }

  private async onChipCriado(payload: EventPayloadMap['chip.criado']): Promise<void> {
    this.state.chips.set(payload.id, payload);
    this.emit('chip:criado', payload);
  }

  private async onChipAtualizado(payload: EventPayloadMap['chip.atualizado']): Promise<void> {
    const existing = this.state.chips.get(payload.id);
    if (existing) {
      const updated = { ...existing, ...payload };
      this.state.chips.set(payload.id, updated);
      this.emit('chip:atualizado', updated);
    }
  }

  private async onChipConectado(payload: EventPayloadMap['chip.conectado']): Promise<void> {
    const existing = this.state.chips.get(payload.id);
    if (existing) {
      existing.status = 'conectado';
      existing.sessaoId = payload.sessaoId;
      existing.ultimaConexaoAt = new Date().toISOString();
      this.emit('chip:conectado', existing);
    }
  }

  private async onChipDesconectado(payload: EventPayloadMap['chip.desconectado']): Promise<void> {
    const existing = this.state.chips.get(payload.id);
    if (existing) {
      existing.status = 'desconectado';
      this.emit('chip:desconectado', { chip: existing, motivo: payload.motivo });
    }
  }

  private async onSessaoIniciada(payload: EventPayloadMap['sessao.iniciada']): Promise<void> {
    this.state.sessoes.set(payload.id, payload);
    this.emit('sessao:iniciada', payload);
  }

  private async onSessaoQrCode(payload: EventPayloadMap['sessao.qr_code']): Promise<void> {
    const existing = this.state.sessoes.get(payload.id);
    if (existing) {
      existing.status = 'qr_code';
      existing.qrCode = payload.qrCode;
      existing.atualizadaAt = new Date().toISOString();
      this.emit('sessao:qr_code', existing);
    }
  }

  private async onSessaoConectada(payload: EventPayloadMap['sessao.conectada']): Promise<void> {
    const existing = this.state.sessoes.get(payload.id);
    if (existing) {
      existing.status = 'conectado';
      existing.atualizadaAt = new Date().toISOString();
      this.emit('sessao:conectada', existing);
    }
  }

  private async onSessaoDesconectada(payload: EventPayloadMap['sessao.desconectada']): Promise<void> {
    const existing = this.state.sessoes.get(payload.id);
    if (existing) {
      existing.status = 'desconectado';
      existing.atualizadaAt = new Date().toISOString();
      this.emit('sessao:desconectada', { sessao: existing, motivo: payload.motivo });
    }
  }

  private async onSessaoErro(payload: EventPayloadMap['sessao.erro']): Promise<void> {
    const existing = this.state.sessoes.get(payload.id);
    if (existing) {
      existing.status = 'erro';
      existing.erro = payload.erro;
      existing.atualizadaAt = new Date().toISOString();
      this.emit('sessao:erro', existing);
    }
  }

  // ============================================================================
  // API Pública - Conversas
  // ============================================================================

  async criarConversa(conversa: Omit<Conversa, 'id'> & { id?: string }): Promise<Conversa> {
    const id = conversa.id ?? crypto.randomUUID();
    const nova: Conversa = { ...conversa, id } as Conversa;

    await this.journal.append('conversa.criada', nova);
    this.state.conversas.set(id, nova);
    this.emit('conversa:criada', nova);
    return nova;
  }

  async atualizarConversa(id: string, dados: Partial<Conversa>): Promise<Conversa | null> {
    const existing = this.state.conversas.get(id);
    if (!existing) return null;

    const version = (existing.meta?.version as number ?? 0) + 1;
    const atualizada = { 
      ...existing, 
      ...dados, 
      meta: { ...existing.meta, ...(dados.meta ?? {}), version } 
    };

    // Journal payload needs version at top level for idempotency key generation
    const journalPayload = { ...atualizada, version };

    await this.journal.append('conversa.atualizada', journalPayload);
    this.state.conversas.set(id, atualizada);
    this.emit('conversa:atualizada', atualizada);
    return atualizada;
  }

  async fecharConversa(id: string): Promise<boolean> {
    const existing = this.state.conversas.get(id);
    if (!existing) return false;

    await this.journal.append('conversa.fechada', { id });
    existing.status = 'fechada';
    this.emit('conversa:fechada', existing);
    return true;
  }

  async arquivarConversa(id: string, arquivado: boolean = true): Promise<Conversa | null> {
    const existing = this.state.conversas.get(id);
    if (!existing) return null;

    const arquivadoAt = new Date().toISOString();
    await this.journal.append('conversa.arquivada', { id, arquivado, arquivadoAt });
    existing.status = arquivado ? 'arquivada' : 'aberta';
    this.emit('conversa:arquivada', { ...existing, arquivado, arquivadoAt });
    return existing;
  }

  getConversa(id: string): Conversa | undefined {
    return this.state.conversas.get(id);
  }

  listarConversas(filtro?: Partial<Conversa>): Conversa[] {
    let result = Array.from(this.state.conversas.values());
    if (filtro) {
      result = result.filter(c => Object.entries(filtro).every(([k, v]) => c[k as keyof Conversa] === v));
    }
    return result;
  }

  // ============================================================================
  // API Pública - Mensagens
  // ============================================================================

  async criarMensagem(mensagem: Omit<Mensagem, 'id'> & { id?: string }): Promise<Mensagem> {
    const id = mensagem.id ?? crypto.randomUUID();
    const nova: Mensagem = { ...mensagem, id } as Mensagem;

    await this.journal.append('mensagem.criada', nova);
    this.state.mensagens.set(id, nova);
    this.emit('mensagem:criada', nova);
    return nova;
  }

  async atualizarStatusMensagem(id: string, status: Mensagem['status'], messageId?: string): Promise<Mensagem | null> {
    const existing = this.state.mensagens.get(id);
    if (!existing) return null;

    await this.journal.append('mensagem.atualizada', { id, status });
    existing.status = status;
    if (messageId) (existing as unknown as Record<string, unknown>).messageId = messageId;
    if (status === 'enviada' || status === 'entregue' || status === 'lida') {
      await this.journal.append('mensagem.enviada', { id, messageId: messageId ?? '', timestamp: new Date().toISOString() });
    }
    this.emit('mensagem:atualizada', existing);
    return existing;
  }

  getMensagem(id: string): Mensagem | undefined {
    return this.state.mensagens.get(id);
  }

  listarMensagens(conversaId: string): Mensagem[] {
    return Array.from(this.state.mensagens.values()).filter(m => m.conversaId === conversaId);
  }

  // ============================================================================
  // API Pública - Contatos
  // ============================================================================

  async criarContato(contato: Omit<Contato, 'id'> & { id?: string }): Promise<Contato> {
    const id = contato.id ?? crypto.randomUUID();
    const novo: Contato = { ...contato, id } as Contato;

    await this.journal.append('contato.criado', novo);
    this.state.contatos.set(id, novo);
    this.emit('contato:criado', novo);
    return novo;
  }

  async atualizarContato(id: string, dados: Partial<Contato>): Promise<Contato | null> {
    const existing = this.state.contatos.get(id);
    if (!existing) return null;

    const version = (existing.meta?.version as number ?? 0) + 1;
    const atualizado = { ...existing, ...dados, meta: { ...existing.meta, ...(dados.meta ?? {}), version } };

    // Journal payload needs version at top level for idempotency key generation
    const journalPayload = { ...atualizado, version };

    await this.journal.append('contato.atualizado', journalPayload);
    this.state.contatos.set(id, atualizado);
    this.emit('contato:atualizado', atualizado);
    return atualizado;
  }

  getContato(id: string): Contato | undefined {
    return this.state.contatos.get(id);
  }

  getContatoPorTelefone(telefone: string): Contato | undefined {
    return Array.from(this.state.contatos.values()).find(c => c.telefone === telefone);
  }

  // ============================================================================
  // API Pública - Chips
  // ============================================================================

  async criarChip(chip: Omit<Chip, 'id'> & { id?: string }): Promise<Chip> {
    const id = chip.id ?? crypto.randomUUID();
    const novo: Chip = { ...chip, id } as Chip;

    await this.journal.append('chip.criado', novo);
    this.state.chips.set(id, novo);
    this.emit('chip:criado', novo);
    return novo;
  }

  async atualizarChip(id: string, dados: Partial<Chip>): Promise<Chip | null> {
    const existing = this.state.chips.get(id);
    if (!existing) return null;

    const atualizado = { ...existing, ...dados };

    await this.journal.append('chip.atualizado', atualizado);
    this.state.chips.set(id, atualizado);
    this.emit('chip:atualizado', atualizado);
    return atualizado;
  }

  async conectarChip(chipId: string, sessaoId: string): Promise<Chip | null> {
    const existing = this.state.chips.get(chipId);
    if (!existing) return null;

    await this.journal.append('chip.conectado', { id: chipId, sessaoId });
    existing.status = 'conectado';
    existing.sessaoId = sessaoId;
    existing.ultimaConexaoAt = new Date().toISOString();
    this.emit('chip:conectado', existing);
    return existing;
  }

  async desconectarChip(chipId: string, motivo?: string): Promise<Chip | null> {
    const existing = this.state.chips.get(chipId);
    if (!existing) return null;

    await this.journal.append('chip.desconectado', { id: chipId, motivo });
    existing.status = 'desconectado';
    this.emit('chip:desconectado', { chip: existing, motivo });
    return existing;
  }

  getChip(id: string): Chip | undefined {
    return this.state.chips.get(id);
  }

  // ============================================================================
  // API Pública - Sessões
  // ============================================================================

  async iniciarSessao(sessao: Omit<Sessao, 'id'> & { id?: string }): Promise<Sessao> {
    const id = sessao.id ?? crypto.randomUUID();
    const nova: Sessao = { ...sessao, id } as Sessao;

    await this.journal.append('sessao.iniciada', nova);
    this.state.sessoes.set(id, nova);
    this.emit('sessao:iniciada', nova);
    return nova;
  }

  async atualizarSessaoQrCode(sessaoId: string, qrCode: string): Promise<Sessao | null> {
    const existing = this.state.sessoes.get(sessaoId);
    if (!existing) return null;

    await this.journal.append('sessao.qr_code', { id: sessaoId, qrCode });
    existing.status = 'qr_code';
    existing.qrCode = qrCode;
    existing.atualizadaAt = new Date().toISOString();
    this.emit('sessao:qr_code', existing);
    return existing;
  }

  async conectarSessao(sessaoId: string, telefone: string): Promise<Sessao | null> {
    const existing = this.state.sessoes.get(sessaoId);
    if (!existing) return null;

    await this.journal.append('sessao.conectada', { id: sessaoId, telefone });
    existing.status = 'conectado';
    existing.atualizadaAt = new Date().toISOString();
    this.emit('sessao:conectada', existing);
    return existing;
  }

  async desconectarSessao(sessaoId: string, motivo?: string): Promise<Sessao | null> {
    const existing = this.state.sessoes.get(sessaoId);
    if (!existing) return null;

    await this.journal.append('sessao.desconectada', { id: sessaoId, motivo });
    existing.status = 'desconectado';
    existing.atualizadaAt = new Date().toISOString();
    this.emit('sessao:desconectada', { sessao: existing, motivo });
    return existing;
  }

  async erroSessao(sessaoId: string, erro: string): Promise<Sessao | null> {
    const existing = this.state.sessoes.get(sessaoId);
    if (!existing) return null;

    await this.journal.append('sessao.erro', { id: sessaoId, erro });
    existing.status = 'erro';
    existing.erro = erro;
    existing.atualizadaAt = new Date().toISOString();
    this.emit('sessao:erro', existing);
    return existing;
  }

  getSessao(id: string): Sessao | undefined {
    return this.state.sessoes.get(id);
  }

  // ============================================================================
  // Persistência e Métricas
  // ============================================================================

  private async persist(): Promise<void> {
    // Força flush do journal (já faz fsync por append)
    // Métricas são coletadas automaticamente
  }

  getMetrics(): MotorMetrics {
    return this.journal.getMetrics();
  }

  async trim(maxBytes?: number): Promise<{ removedFiles: number; removedBytes: number }> {
    const result = await this.journal.trim(maxBytes);
    return { removedFiles: result.removedFiles, removedBytes: result.removedBytes };
  }

  // ============================================================================
  // Lifecycle
  // ============================================================================

  async shutdown(): Promise<void> {
    if (this.persistTimer) clearInterval(this.persistTimer);
    await this.journal.close();
    this.emit('shutdown');
  }

  isReady(): boolean {
    return this.isInitialized;
  }

  // Expor estado para testes/debug
  getState(): Readonly<MotorState> {
    return this.state;
  }
}

export async function createMotor(options: MotorOptions): Promise<Motor> {
  const motor = new Motor(options);
  await motor.initialize();
  return motor;
}

export default Motor;