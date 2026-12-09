import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { open, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export const JOURNAL_VERSION = 1 as const;
export const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
export const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const MANIFEST_NAME = 'manifest.json';

const FLUSH_EVERY = 64;

export interface JournalEntry<Payload = unknown> {
  id: string;
  version: typeof JOURNAL_VERSION;
  scope: string;
  key: string;
  payload: Payload;
  timestamp: number;
  checksum: string;
}

export interface SegmentInfo {
  file: string;
  /** Posição de criação no journal; a ordem do replay não depende do relógio. */
  ordinal: number;
  bytes: number;
  entries: number;
  firstTimestamp: number;
  lastTimestamp: number;
}

export interface Manifest {
  version: typeof JOURNAL_VERSION;
  generation: string;
  segments: SegmentInfo[];
  totalBytes: number;
  totalEntries: number;
}

export interface AppendInput<Payload> {
  scope: string;
  key: string;
  payload: Payload;
}

/** Gancho usado somente por testes para injetar falhas de disco (ex.: ENOSPC). */
export interface JournalFaults {
  beforeWrite?: (info: { segment: string | null; entries: number }) => NodeJS.ErrnoException | null | undefined;
}

export interface JournalOptions {
  directory: string;
  maxBytes?: number;
  maxAgeMs?: number;
  /** Projeções sem checkpoint precisam de todos os segmentos para replay. */
  preserveSegments?: boolean;
  /** Limite total rígido: recusa novos eventos em vez de apagar estado. */
  maxTotalBytes?: number;
  sync?: boolean;
  faults?: JournalFaults;
}

interface ActiveSegment {
  file: string;
  handle: FileHandle;
  bytes: number;
  entries: number;
}

export function computeChecksum(scope: string, key: string, payloadJson: string, timestamp: number): string {
  return createHash('sha256')
    .update(`${scope}|${key}|${payloadJson}|${timestamp}`)
    .digest('hex')
    .slice(0, 16);
}

function generationFileName(generation: string): string {
  return `journal-${generation}-`;
}

const SEGMENT_RE = /^journal-([0-9a-f]{16})-\d+-\d+-[0-9a-f]{8}\.log$/;

/** Um segmento só é aceito se o nome for gerado por este journal e pertencer à geração. */
function isSegmentOfGeneration(file: string, generation: string): boolean {
  if (!SEGMENT_RE.test(file)) return false;
  return file.startsWith(generationFileName(generation));
}

function segmentFile(generation: string): string {
  const stamp = Date.now();
  const pid = process.pid;
  const salt = randomBytes(4).toString('hex');
  return `${generationFileName(generation)}${stamp}-${pid}-${salt}.log`;
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error;
}

function serializeEntry<Payload>(entry: JournalEntry<Payload>): string {
  return `${JSON.stringify(entry)}\n`;
}

function parseEntry<Payload = unknown>(line: string): JournalEntry<Payload> | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<JournalEntry<Payload>>;
  if (candidate.version !== JOURNAL_VERSION) return null;
  if (typeof candidate.id !== 'string' || candidate.id.length === 0) return null;
  if (typeof candidate.scope !== 'string' || candidate.scope.length === 0) return null;
  if (typeof candidate.key !== 'string' || candidate.key.length === 0) return null;
  if (typeof candidate.timestamp !== 'number' || !Number.isFinite(candidate.timestamp)) return null;
  if (candidate.payload === undefined) return null;
  let payloadJson: string;
  try {
    payloadJson = JSON.stringify(candidate.payload);
  } catch {
    return null;
  }
  if (payloadJson === undefined) return null;
  const expected = computeChecksum(candidate.scope, candidate.key, payloadJson, candidate.timestamp);
  if (candidate.checksum !== expected) return null;
  return candidate as JournalEntry<Payload>;
}

function validManifest(value: unknown): value is Manifest {
  if (!value || typeof value !== 'object') return false;
  const m = value as Partial<Manifest>;
  if (m.version !== JOURNAL_VERSION) return false;
  if (typeof m.generation !== 'string' || !/^[0-9a-f]{16}$/.test(m.generation)) return false;
  if (!Array.isArray(m.segments)) return false;
  for (const segment of m.segments) {
    if (!segment || typeof segment !== 'object') return false;
    const s = segment as Partial<SegmentInfo>;
    if (typeof s.file !== 'string' || !SEGMENT_RE.test(s.file) || s.file.includes('/') || s.file.includes('\\')) return false;
    if (s.ordinal !== undefined && (typeof s.ordinal !== 'number' || !Number.isFinite(s.ordinal) || s.ordinal < 0)) return false;
    if (typeof s.bytes !== 'number' || !Number.isFinite(s.bytes) || s.bytes < 0) return false;
    if (typeof s.entries !== 'number' || !Number.isFinite(s.entries) || s.entries < 0) return false;
    if (typeof s.firstTimestamp !== 'number' || !Number.isFinite(s.firstTimestamp)) return false;
    if (typeof s.lastTimestamp !== 'number' || !Number.isFinite(s.lastTimestamp)) return false;
  }
  return true;
}

function readManifestSync(directory: string): Manifest | null {
  try {
    const value: unknown = JSON.parse(readFileSync(join(directory, MANIFEST_NAME), 'utf8'));
    if (!validManifest(value)) return null;
    const segments = value.segments
      .filter((s) => isSegmentOfGeneration(s.file, value.generation))
      .map((s, index) => ({ ...s, ordinal: s.ordinal ?? index }));
    return {
      version: JOURNAL_VERSION,
      generation: value.generation,
      segments,
      totalBytes: segments.reduce((sum, s) => sum + s.bytes, 0),
      totalEntries: segments.reduce((sum, s) => sum + s.entries, 0),
    };
  } catch {
    return null;
  }
}

function writeManifestSync(directory: string, manifest: Manifest): void {
  const target = join(directory, MANIFEST_NAME);
  const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const json = JSON.stringify(manifest);
  try {
    const fd = openSync(tmp, 'w');
    try {
      writeFileSync(fd, json, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, target);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* arquivo temporário pode não existir */ }
    throw error;
  }
}

async function replaceFile(tmp: string, target: string): Promise<void> {
  // No Windows, dois journals atualizando o manifesto ao mesmo tempo podem receber
  // EPERM/EBUSY no rename. Tenta de novo com espera curta em vez de perder o arquivo.
  for (let tentativa = 0; tentativa < 100; tentativa += 1) {
    try {
      await rename(tmp, target);
      return;
    } catch (error) {
      const code = isErrnoException(error) ? error.code : undefined;
      if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY' && code !== 'EEXIST') throw error;
      await new Promise((resolve) => setTimeout(resolve, 5 + Math.floor(Math.random() * 10)));
    }
  }
  await rename(tmp, target);
}

/** Conta entradas válidas e bytes reais de um segmento durante a recuperação. */
function scanSegmentSync(directory: string, file: string): Omit<SegmentInfo, 'ordinal'> {
  const path = join(directory, file);
  const stats = statSync(path);
  let entries = 0;
  let firstTimestamp = 0;
  let lastTimestamp = 0;
  let content = '';
  try {
    content = readFileSync(path, 'utf8');
  } catch {
    return { file, bytes: stats.size, entries: 0, firstTimestamp: stats.mtimeMs, lastTimestamp: stats.mtimeMs };
  }
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    const entry = parseEntry(line);
    if (!entry) continue;
    entries += 1;
    if (firstTimestamp === 0 || entry.timestamp < firstTimestamp) firstTimestamp = entry.timestamp;
    if (entry.timestamp > lastTimestamp) lastTimestamp = entry.timestamp;
  }
  return {
    file,
    bytes: stats.size,
    entries,
    firstTimestamp: firstTimestamp || stats.mtimeMs,
    lastTimestamp: lastTimestamp || stats.mtimeMs,
  };
}

function reconcileSync(directory: string, manifest: Manifest): Manifest {
  const files = readdirSync(directory).filter((name) => isSegmentOfGeneration(name, manifest.generation));
  // A ordem persistida (ordinal) é a fonte da verdade e não depende do relógio.
  // Segmentos criados por outro processo entram no fim, na ordem do sistema de arquivos.
  const ordem = new Map(manifest.segments.map((segment) => [segment.file, segment.ordinal]));
  const conhecidos = manifest.segments.filter((segment) => files.includes(segment.file));
  const novos = files.filter((file) => !ordem.has(file));
  const segments: SegmentInfo[] = conhecidos.map((segment) => ({ ...scanSegmentSync(directory, segment.file), ordinal: segment.ordinal }));
  let proximo = Math.max(-1, ...manifest.segments.map((s) => s.ordinal), -1) + 1;
  for (const file of novos) segments.push({ ...scanSegmentSync(directory, file), ordinal: proximo++ });
  segments.sort((a, b) => a.ordinal - b.ordinal);
  return {
    version: JOURNAL_VERSION,
    generation: manifest.generation,
    segments,
    totalBytes: segments.reduce((sum, s) => sum + s.bytes, 0),
    totalEntries: segments.reduce((sum, s) => sum + s.entries, 0),
  };
}

/**
 * Manifesto ilegível (JSON quebrado, campos inválidos) NÃO apaga o histórico: procura no diretório
 * os segmentos gerados por este journal e reconstrói o manifesto a partir deles. Se houver mais de
 * uma geração, preserva a que tem registro mais recente; as demais ficam intactas no disco.
 */
function salvageFromDiskSync(directory: string): Manifest | null {
  const porGeracao = new Map<string, { file: string; mtimeMs: number }[]>();
  for (const name of readdirSync(directory)) {
    const match = SEGMENT_RE.exec(name);
    if (!match) continue;
    const geracao = match[1]!;
    const lista = porGeracao.get(geracao) ?? [];
    lista.push({ file: name, mtimeMs: statSync(join(directory, name)).mtimeMs });
    porGeracao.set(geracao, lista);
  }
  if (porGeracao.size === 0) return null;
  let escolhida = '';
  let maisRecente = -Infinity;
  for (const [geracao, lista] of porGeracao) {
    const ultimo = Math.max(...lista.map((item) => item.mtimeMs));
    if (ultimo > maisRecente) { maisRecente = ultimo; escolhida = geracao; }
  }
  const arquivos = (porGeracao.get(escolhida) ?? []).sort((a, b) => a.mtimeMs - b.mtimeMs || a.file.localeCompare(b.file));
  const segments = arquivos.map((item, index) => ({ ...scanSegmentSync(directory, item.file), ordinal: index }));
  return {
    version: JOURNAL_VERSION,
    generation: escolhida,
    segments,
    totalBytes: segments.reduce((sum, s) => sum + s.bytes, 0),
    totalEntries: segments.reduce((sum, s) => sum + s.entries, 0),
  };
}

function loadOrCreateManifestSync(directory: string): { manifest: Manifest; fresh: boolean } {
  mkdirSync(directory, { recursive: true });
  const existing = readManifestSync(directory);
  if (existing) return { manifest: existing, fresh: false };

  // Manifesto presente porém corrompido: reconstrói a partir dos segmentos, sem descartar dados.
  if (existsSync(join(directory, MANIFEST_NAME))) {
    const recuperado = salvageFromDiskSync(directory);
    if (recuperado) {
      writeManifestSync(directory, recuperado);
      return { manifest: recuperado, fresh: false };
    }
  }

  const freshManifest: Manifest = {
    version: JOURNAL_VERSION,
    generation: randomBytes(8).toString('hex'),
    segments: [],
    totalBytes: 0,
    totalEntries: 0,
  };
  const target = join(directory, MANIFEST_NAME);

  // Primeira abertura: criação exclusiva evita duas instâncias escolherem gerações
  // diferentes e uma delas ficar com segmentos órfãos.
  if (!existsSync(target)) {
    try {
      const fd = openSync(target, 'wx');
      try {
        writeFileSync(fd, JSON.stringify(freshManifest), 'utf8');
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      return { manifest: freshManifest, fresh: true };
    } catch (error) {
      if (!isErrnoException(error) || error.code !== 'EEXIST') throw error;
      const winner = readManifestSync(directory);
      if (winner) return { manifest: winner, fresh: false };
    }
  }

  // Sem manifesto: começa uma geração nova.
  writeManifestSync(directory, freshManifest);
  return { manifest: freshManifest, fresh: true };
}

const LOCK_NAME = '.journal.lock';
const LOCK_STALE_MS = 15_000;
const LOCK_WAIT_MS = 5_000;

/** Trava curta entre processos no mesmo diretório; arquivo órfão de processo morto é descartado. */
async function withJournalLock<T>(directory: string, task: () => Promise<T>): Promise<T> {
  const lock = join(directory, LOCK_NAME);
  const prazo = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = openSync(lock, 'wx');
      try { writeFileSync(fd, `${process.pid}`, 'utf8'); } finally { closeSync(fd); }
      break;
    } catch (error) {
      if (!isErrnoException(error) || error.code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) unlinkSync(lock);
      } catch { /* outra instância liberou agora */ }
      if (Date.now() > prazo) throw new Error('Journal: não foi possível obter a trava do manifesto.');
      await new Promise((resolve) => setTimeout(resolve, 5 + Math.floor(Math.random() * 10)));
    }
  }
  try {
    return await task();
  } finally {
    try { unlinkSync(lock); } catch { /* já removida */ }
  }
}

export class DurableJournal<Payload = unknown> {
  private readonly directory: string;
  private readonly maxBytes: number;
  private readonly maxAgeMs: number;
  private readonly preserveSegments: boolean;
  private readonly maxTotalBytes: number;
  private readonly syncEnabled: boolean;
  private readonly faults: JournalFaults | undefined;
  private manifest: Manifest;
  private active: ActiveSegment | null = null;
  private chain: Promise<void> = Promise.resolve();
  private dirty = 0;
  private closed = false;

  constructor(options: JournalOptions) {
    this.directory = options.directory;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    this.preserveSegments = options.preserveSegments ?? false;
    this.maxTotalBytes = options.maxTotalBytes ?? Infinity;
    this.syncEnabled = options.sync ?? true;
    this.faults = options.faults;

    const loaded = loadOrCreateManifestSync(this.directory);
    this.manifest = loaded.fresh ? loaded.manifest : reconcileSync(this.directory, loaded.manifest);
    if (!loaded.fresh) writeManifestSync(this.directory, this.manifest);
  }

  getManifest(): Manifest {
    return structuredClone(this.manifest);
  }

  append(input: AppendInput<Payload>): Promise<string> {
    if (this.closed) return Promise.reject(new Error('Journal closed'));
    return this.enqueue(() => this.appendInternal(input));
  }

  async *replay(
    handler: (entry: JournalEntry<Payload>) => Promise<void> | void,
  ): AsyncGenerator<JournalEntry<Payload>, void, void> {
    await this.chain;
    const segments = [...this.manifest.segments].sort((a, b) => a.ordinal - b.ordinal);
    for (const segment of segments) {
      const path = join(this.directory, segment.file);
      const input = createReadStream(path, { encoding: 'utf8' });
      const lines = createInterface({ input, crlfDelay: Infinity });
      try {
        for await (const line of lines) {
          if (!line.trim()) continue;
          const entry = parseEntry<Payload>(line);
          if (!entry) continue;
          try {
            await handler(entry);
          } catch {
            // Uma falha do consumidor não interrompe a leitura do restante do journal.
          }
          yield entry;
        }
      } catch {
        // Segmento removido entre a leitura do manifesto e o replay: ignora e continua.
      } finally {
        lines.close();
        input.destroy();
      }
    }
  }

  trim(): Promise<number> {
    return this.enqueue(() => this.trimInternal());
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.chain;
    await this.closeActive();
    await this.flushManifest();
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task);
    this.chain = run.then(() => undefined, () => undefined);
    return run;
  }

  private async appendInternal(input: AppendInput<Payload>): Promise<string> {
    if (typeof input.scope !== 'string' || input.scope.length === 0) throw new TypeError('scope deve ser string não vazia');
    if (typeof input.key !== 'string' || input.key.length === 0) throw new TypeError('key deve ser string não vazia');

    let payloadJson: string;
    try {
      const serialized = JSON.stringify(input.payload);
      if (serialized === undefined) throw new TypeError('payload precisa ser serializável em JSON');
      payloadJson = serialized;
    } catch (error) {
      throw new TypeError(`payload precisa ser serializável em JSON: ${(error as Error).message}`);
    }

    const fault = this.faults?.beforeWrite?.({
      segment: this.active?.file ?? null,
      entries: this.active?.entries ?? 0,
    });
    if (fault) throw fault;

    const id = randomUUID();
    const timestamp = Date.now();
    const entry: JournalEntry<Payload> = {
      id,
      version: JOURNAL_VERSION,
      scope: input.scope,
      key: input.key,
      payload: input.payload,
      timestamp,
      checksum: computeChecksum(input.scope, input.key, payloadJson, timestamp),
    };
    const line = serializeEntry(entry);
    const bytes = Buffer.byteLength(line, 'utf8');
    if (Number.isFinite(this.maxTotalBytes) && await this.diskBytesExceed(bytes)) {
      throw new Error('Journal atingiu o limite total; exporte/preserve o estado antes de continuar. Nenhum segmento foi apagado.');
    }

    if (!this.active) {
      await this.startSegment(timestamp);
    } else if (this.active.entries > 0 && this.active.bytes + bytes > this.maxBytes) {
      await this.closeActive();
      await this.startSegment(timestamp);
    }

    const active = this.active;
    if (!active) throw new Error('Segmento ativo não foi criado');
    await active.handle.write(line, null, 'utf8');
    if (this.syncEnabled) await active.handle.sync();

    const previousEntries = active.entries;
    active.bytes += bytes;
    active.entries += 1;

    const info = this.manifest.segments.find((s) => s.file === active.file);
    if (info) {
      info.bytes = active.bytes;
      info.entries = active.entries;
      info.lastTimestamp = timestamp;
      if (previousEntries === 0) info.firstTimestamp = timestamp;
    }
    this.manifest.totalBytes += bytes;
    this.manifest.totalEntries += 1;
    this.dirty += 1;
    if (this.dirty >= FLUSH_EVERY) await this.flushManifest();
    return id;
  }

  /**
   * Quota é conferida nos bytes realmente presentes no disco, não só no manifesto em memória.
   * Sem isso, dois processos com manifestos defasados aceitavam juntos mais do que o limite.
   */
  private async diskBytesExceed(extraBytes: number): Promise<boolean> {
    let total = extraBytes;
    for (const name of await readdir(this.directory)) {
      if (!isSegmentOfGeneration(name, this.manifest.generation)) continue;
      try { total += (await stat(join(this.directory, name))).size; } catch { /* segmento removido agora */ }
    }
    return total > this.maxTotalBytes;
  }

  private nextOrdinal(): number {
    return Math.max(-1, ...this.manifest.segments.map((s) => s.ordinal), -1) + 1;
  }

  private async startSegment(firstTimestamp: number): Promise<void> {
    const file = segmentFile(this.manifest.generation);
    const handle = await open(join(this.directory, file), 'a');
    this.active = { file, handle, bytes: 0, entries: 0 };
    this.manifest.segments.push({
      file,
      ordinal: this.nextOrdinal(),
      bytes: 0,
      entries: 0,
      firstTimestamp,
      lastTimestamp: firstTimestamp,
    });
    // Write-ahead: o manifesto referencia o segmento antes da primeira linha,
    // para que um crash no meio da escrita ainda permita recuperar o arquivo.
    try {
      await this.flushManifest();
    } catch (error) {
      await handle.close().catch(() => undefined);
      this.active = null;
      throw error;
    }
  }

  private async closeActive(): Promise<void> {
    const active = this.active;
    if (!active) return;
    this.active = null;
    if (this.syncEnabled) await active.handle.sync().catch(() => undefined);
    await active.handle.close();
  }

  /**
   * Grava o manifesto fundindo com o que já está no disco. Dois journals independentes no mesmo
   * diretório deixam de sobrescrever um ao outro; a seção crítica é curta e protegida por um
   * arquivo de trava com prazo (processo morto não trava o journal para sempre).
   */
  private async flushManifest(): Promise<void> {
    this.manifest.segments.sort((a, b) => a.ordinal - b.ordinal);
    const target = join(this.directory, MANIFEST_NAME);
    await withJournalLock(this.directory, async () => {
      const emDisco = readManifestSync(this.directory);
      if (emDisco && emDisco.generation === this.manifest.generation) {
        const meus = new Set(this.manifest.segments.map((s) => s.file));
        for (const segment of emDisco.segments) {
          if (!meus.has(segment.file)) this.manifest.segments.push(segment);
        }
        this.manifest.segments.sort((a, b) => a.ordinal - b.ordinal);
        this.manifest.segments = this.manifest.segments.filter((s) =>
          existsSync(join(this.directory, s.file)) || s.file === this.active?.file,
        );
      }
      this.manifest.totalBytes = this.manifest.segments.reduce((sum, s) => sum + s.bytes, 0);
      this.manifest.totalEntries = this.manifest.segments.reduce((sum, s) => sum + s.entries, 0);

      const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      try {
        await writeFile(tmp, JSON.stringify(this.manifest), 'utf8');
        if (this.syncEnabled) {
          const handle = await open(tmp, 'r+');
          try { await handle.sync(); } finally { await handle.close(); }
        }
        await replaceFile(tmp, target);
        if (this.syncEnabled) await this.syncDirectory();
        this.dirty = 0;
      } catch (error) {
        try { await unlink(tmp); } catch { /* temporário já removido */ }
        throw error;
      }
    });
  }

  private async syncDirectory(): Promise<void> {
    // fsync de diretório não existe no Windows; a falha é inofensiva.
    try {
      const handle = await open(this.directory, 'r');
      try { await handle.sync(); } finally { await handle.close(); }
    } catch {
      /* plataforma sem suporte */
    }
  }

  private async trimInternal(): Promise<number> {
    if (this.preserveSegments) return 0;
    const now = Date.now();
    let removedBytes = 0;
    const activeFile = this.active?.file ?? null;

    const expired = this.manifest.segments
      .filter((s) => s.file !== activeFile && now - s.lastTimestamp > this.maxAgeMs)
      .sort((a, b) => a.lastTimestamp - b.lastTimestamp);

    // Mantém pelo menos um segmento: se todos expiraram, preserva o mais novo.
    while (expired.length > 0 && this.manifest.segments.length - expired.length < 1) {
      expired.pop();
    }

    for (const segment of expired) {
      removedBytes += await this.removeSegment(segment);
    }

    while (this.manifest.totalBytes > this.maxBytes && this.manifest.segments.length > 1) {
      const candidate = [...this.manifest.segments]
        .filter((s) => s.file !== activeFile)
        .sort((a, b) => a.ordinal - b.ordinal)[0];
      if (!candidate) break;
      removedBytes += await this.removeSegment(candidate);
    }

    this.manifest.segments.sort((a, b) => a.ordinal - b.ordinal);
    this.manifest.totalBytes = this.manifest.segments.reduce((sum, s) => sum + s.bytes, 0);
    this.manifest.totalEntries = this.manifest.segments.reduce((sum, s) => sum + s.entries, 0);
    await this.flushManifest();
    return removedBytes;
  }

  private async removeSegment(segment: SegmentInfo): Promise<number> {
    let bytes = segment.bytes;
    try { bytes = (await stat(join(this.directory, segment.file))).size; } catch { /* usa o manifesto */ }
    try {
      await unlink(join(this.directory, segment.file));
    } catch (error) {
      if (!isErrnoException(error) || error.code !== 'ENOENT') throw error;
    }
    this.manifest.segments = this.manifest.segments.filter((s) => s.file !== segment.file);
    this.manifest.totalBytes = this.manifest.segments.reduce((sum, s) => sum + s.bytes, 0);
    this.manifest.totalEntries = this.manifest.segments.reduce((sum, s) => sum + s.entries, 0);
    return bytes;
  }
}

export function createJournal<Payload = unknown>(options: JournalOptions): DurableJournal<Payload> {
  return new DurableJournal<Payload>(options);
}

export function deduplicateScopeKey<Payload>(entries: Iterable<JournalEntry<Payload>>): JournalEntry<Payload>[] {
  const latest = new Map<string, JournalEntry<Payload>>();
  for (const entry of entries) {
    const dedupeKey = `${entry.scope}\u0000${entry.key}`;
    const current = latest.get(dedupeKey);
    if (!current || entry.timestamp >= current.timestamp) latest.set(dedupeKey, entry);
  }
  return [...latest.values()];
}
