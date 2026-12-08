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
import { open, rename, stat, unlink, writeFile } from 'node:fs/promises';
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
    if (typeof s.file !== 'string') return false;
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
    return {
      version: JOURNAL_VERSION,
      generation: value.generation,
      segments: value.segments.map((s) => ({ ...s })),
      totalBytes: value.segments.reduce((sum, s) => sum + s.bytes, 0),
      totalEntries: value.segments.reduce((sum, s) => sum + s.entries, 0),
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
function scanSegmentSync(directory: string, file: string): SegmentInfo {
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
  const prefix = generationFileName(manifest.generation);
  const files = readdirSync(directory).filter((name) => name.startsWith(prefix) && name.endsWith('.log'));
  // A ordem persistida desempata segmentos criados no mesmo milissegundo.
  // O nome contém sal aleatório e não representa ordem de captura.
  const ordem = new Map(manifest.segments.map((segment, index) => [segment.file, index]));
  files.sort((a, b) => (ordem.get(a) ?? Infinity) - (ordem.get(b) ?? Infinity));
  const segments = files.map((file) => scanSegmentSync(directory, file));
  segments.sort((a, b) => a.firstTimestamp - b.firstTimestamp);
  return {
    version: JOURNAL_VERSION,
    generation: manifest.generation,
    segments,
    totalBytes: segments.reduce((sum, s) => sum + s.bytes, 0),
    totalEntries: segments.reduce((sum, s) => sum + s.entries, 0),
  };
}

function loadOrCreateManifestSync(directory: string): { manifest: Manifest; fresh: boolean } {
  mkdirSync(directory, { recursive: true });
  const existing = readManifestSync(directory);
  if (existing) return { manifest: existing, fresh: false };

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

  // Manifesto presente porém corrompido: começa fresco e ignora a geração antiga.
  writeManifestSync(directory, freshManifest);
  return { manifest: freshManifest, fresh: true };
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
    const segments = [...this.manifest.segments].sort(
      (a, b) => a.firstTimestamp - b.firstTimestamp,
    );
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
    if (this.manifest.totalBytes + bytes > this.maxTotalBytes) {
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

  private async startSegment(firstTimestamp: number): Promise<void> {
    const file = segmentFile(this.manifest.generation);
    const handle = await open(join(this.directory, file), 'a');
    this.active = { file, handle, bytes: 0, entries: 0 };
    this.manifest.segments.push({
      file,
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

  private async flushManifest(): Promise<void> {
    this.manifest.segments.sort((a, b) => a.firstTimestamp - b.firstTimestamp);
    this.manifest.totalBytes = this.manifest.segments.reduce((sum, s) => sum + s.bytes, 0);
    this.manifest.totalEntries = this.manifest.segments.reduce((sum, s) => sum + s.entries, 0);

    const target = join(this.directory, MANIFEST_NAME);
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
        .sort((a, b) => a.firstTimestamp - b.firstTimestamp)[0];
      if (!candidate) break;
      removedBytes += await this.removeSegment(candidate);
    }

    this.manifest.segments.sort((a, b) => a.firstTimestamp - b.firstTimestamp);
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
