// ============================================================================
// Tipos do Motor Ienvia
// ============================================================================

import { createHash } from 'node:crypto';

export interface MotorMetrics {
  appendLatencyMs: {
    min: number;
    max: number;
    avg: number;
    count: number;
    p50: number;
    p95: number;
    p99: number;
  };
  journalSizeBytes: number;
  journalFileCount: number;
  lastTrimAt?: string;
  lastReplayAt?: string;
  replayResult?: ReplayResult;
}

export interface ReplayResult {
  processed: number;
  skipped: number;
  errors: number;
}

export interface TrimResult {
  removedFiles: number;
  removedBytes: number;
  remainingFiles: number;
  remainingBytes: number;
}

export interface BaseJournalOptions {
  directory: string;
  maxFileSize?: number;
  maxFiles?: number;
  retentionMs?: number;
  fsync?: boolean;
}

export interface MotorJournalOptions extends BaseJournalOptions {
  trimIntervalMs?: number;
  metricsIntervalMs?: number;
}

export interface MotorEventTypeMap {
  'conversa.criada': Conversa;
  'conversa.atualizada': Partial<Conversa> & { id: string };
  'conversa.fechada': { id: string };
  'conversa.arquivada': { id: string; arquivado: boolean; arquivadoAt: string };
  'mensagem.criada': Mensagem;
  'mensagem.atualizada': Partial<Mensagem> & { id: string };
  'mensagem.enviada': { id: string; messageId: string; timestamp: string };
  'contato.criado': Contato;
  'contato.atualizado': Partial<Contato> & { id: string };
  'chip.criado': Chip;
  'chip.atualizado': Partial<Chip> & { id: string };
  'chip.conectado': { id: string; sessaoId: string };
  'chip.desconectado': { id: string; motivo?: string };
  'sessao.iniciada': Sessao;
  'sessao.qr_code': { id: string; qrCode: string };
  'sessao.conectada': { id: string; telefone: string };
  'sessao.desconectada': { id: string; motivo?: string };
  'sessao.erro': { id: string; erro: string };
}

export type EventPayloadMap = MotorEventTypeMap;

export interface Conversa {
  id: string;
  contatoId: string;
  chipId: string;
  status: 'aberta' | 'fechada' | 'arquivada';
  ultimaMensagemAt: string; // ISO 8601
  meta?: Record<string, unknown>;
}

export interface Mensagem {
  messageId?: string;
  id: string;
  conversaId: string;
  direcao: 'entrada' | 'saida';
  tipo: 'texto' | 'imagem' | 'documento' | 'audio' | 'video' | 'localizacao' | 'contato' | 'sticker';
  conteudo: string; // texto ou base64/mediaId
  status: 'pendente' | 'enviando' | 'enviada' | 'entregue' | 'lida' | 'falhou';
  timestamp: string; // ISO 8601
  meta?: Record<string, unknown>;
}

export interface Contato {
  id: string;
  telefone: string; // formato E.164
  nome?: string;
  pushName?: string;
  fotoUrl?: string;
  tags?: string[];
  meta?: Record<string, unknown>;
}

export interface Chip {
  id: string;
  telefone: string; // formato E.164
  nome?: string;
  status: 'conectado' | 'desconectado' | 'qr_pendente' | 'bloqueado';
  sessaoId?: string;
  ultimaConexaoAt?: string; // ISO 8601
  meta?: Record<string, unknown>;
}

export interface Sessao {
  id: string;
  chipId: string;
  status: 'iniciando' | 'qr_code' | 'conectado' | 'desconectado' | 'erro';
  qrCode?: string;
  erro?: string;
  iniciadaAt: string; // ISO 8601
  atualizadaAt: string; // ISO 8601
  meta?: Record<string, unknown>;
}

// Tipos de evento do journal
export type MotorEventType =
  | 'conversa.criada'
  | 'conversa.atualizada'
  | 'conversa.fechada'
  | 'conversa.arquivada'
  | 'mensagem.criada'
  | 'mensagem.atualizada'
  | 'mensagem.enviada'
  | 'contato.criado'
  | 'contato.atualizado'
  | 'chip.criado'
  | 'chip.atualizado'
  | 'chip.conectado'
  | 'chip.desconectado'
  | 'sessao.iniciada'
  | 'sessao.qr_code'
  | 'sessao.conectada'
  | 'sessao.desconectada'
  | 'sessao.erro';

export interface MotorEvent<T = unknown> {
  type: MotorEventType;
  scope: string;      // e.g., "conversa:123", "mensagem:456"
  key: string;        // idempotency key within scope
  payload: T;
  meta?: Record<string, unknown>;
}

// Scopes de idempotência por domínio
export const IDEMPOTENCY_SCOPES = {
  conversa: (id: string) => `conversa:${id}`,
  mensagem: (id: string) => `mensagem:${id}`,
  contato: (id: string) => `contato:${id}`,
  chip: (id: string) => `chip:${id}`,
  sessao: (id: string) => `sessao:${id}`,
} as const;

// Helpers para chaves de idempotência
export const IDEMPOTENCY_KEYS = {
  conversa: {
    criar: 'criar',
    atualizar: (v: number) => `atualizar:v${v}`,
    fechar: 'fechar',
    arquivar: (arquivado: boolean) => `arquivar:${arquivado ? 'true' : 'false'}`,
  },
  mensagem: {
    criar: 'criar',
    atualizarStatus: (status: string) => `status:${status}`,
  },
  contato: {
    criar: 'criar',
    atualizar: (v: number) => `atualizar:v${v}`,
  },
  chip: {
    criar: 'criar',
    atualizarStatus: (status: string) => `status:${status}`,
  },
  sessao: {
    iniciar: 'iniciar',
    qrCode: 'qr_code',
    conectar: 'conectar',
    desconectar: 'desconectar',
    erro: (msg: string) => `erro:${createHash('sha256').update(msg).digest('hex').slice(0, 16)}`,
  },
} as const;