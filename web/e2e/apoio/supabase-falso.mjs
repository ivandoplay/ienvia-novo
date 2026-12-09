/**
 * Um "Supabase de mentira" para os testes de ponta a ponta.
 *
 * Os testes do painel não podem depender do banco de verdade (nem escrever nele).
 * Este servidor imita só o pedacinho do Supabase que o painel usa:
 *   - login, sessão e sair            (/auth/v1/...)
 *   - leitura simples de tabelas       (/rest/v1/<tabela>?coluna=eq.valor)
 *   - contagem de linhas               (HEAD + Prefer: count=exact)
 *   - as ações dos chips               (/rest/v1/rpc/create_my_evolution_instance e afins)
 *   - a Inbox                          (/rest/v1/rpc/read_my_inbox, start_my_text_message e afins)
 *   - o Motor de IA e o Treinamento    (/rest/v1/rpc/read_my_ai_settings, save_my_ai_agent e afins; ver ia-no-banco-falso.mjs)
 *   - o depósito de arquivos           (/storage/v1/object/...: assinar, subir, ler e baixar)
 *   - o que o servidor do painel faz com a "chave do servidor" ao receber um aviso da Evolution
 *     (ingest_evolution_message, begin_media_download, complete_media_download)
 *
 * Ele respeita a regra mais importante do banco real: cada pessoa só enxerga as linhas
 * dos workspaces de que participa. As regras de verdade (RLS) são testadas à parte,
 * em supabase/tests, contra as migrações reais.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import {
  CHAVE_DE_SERVICO_DE_TESTE,
  PARTICIPACOES,
  SEGREDOS_DOS_AVISOS,
  SENHA_DE_TESTE,
  USUARIOS,
  WORKSPACES,
  WORKSPACE_INBOX,
  criarInbox,
  criarTabelas,
  previaDaMensagem,
} from './dados.mjs';
import { FUNCOES_DO_CRM, criarCrmDoBanco } from './crm-no-banco-falso.mjs';
import { FUNCOES_DA_IA, criarIaDoBanco } from './ia-no-banco-falso.mjs';
import {
  FUNCOES_SEGURANCA_E_CAMPANHAS,
  criarCampanhasESegurancaDoBanco,
} from './campanhas-seguranca-no-banco-falso.mjs';
import {
  FUNCOES_RECURSOS_E_SIMULADOR,
  criarRecursosESimuladorDoBanco,
} from './recursos-simulador-no-banco-falso.mjs';
import {
  FUNCOES_CONTAS_E_SUPORTE,
  FUNCOES_SERVIDOR_FASE7,
  criarContasESuporteDoBanco,
} from './contas-suporte-no-banco-falso.mjs';

const PORTA = Number(process.env.PORTA_SUPABASE_FALSO ?? 54399);
const SEGREDO_JWT = 'segredo-so-para-testes';
const UMA_HORA = 3600;

const tabelas = criarTabelas();
const contasESuporteDoBanco = criarContasESuporteDoBanco({
  usuarios: USUARIOS,
  workspaces: WORKSPACES,
  participacoes: PARTICIPACOES,
  tabelas,
  senhaPadrao: SENHA_DE_TESTE,
  responder,
});

/** O depósito de arquivos: caminho → { dados, conteudo }. Começa com os arquivos das conversas de exemplo. */
const deposito = new Map(criarInbox().arquivos.map((arquivo) => [arquivo.caminho, { dados: arquivo.dados, conteudo: arquivo.conteudo }]));
/** Endereços assinados que o depósito já entregou: código → { caminho, uso: 'subir' | 'ler' }. */
const assinaturas = new Map();
/** Avisos da Evolution já recebidos (o mesmo aviso nunca é gravado duas vezes). */
const avisosRecebidos = new Set();
/** Só para os testes: quantas das próximas subidas de arquivo vão falhar (simula a internet caindo no meio). */
let subidasQueVaoFalhar = 0;
/** token de acesso → id do usuário */
const sessoes = new Map();
/** token de renovação → id do usuário */
const renovacoes = new Map();

const base64url = (valor) => Buffer.from(valor).toString('base64url');

function criarJwt(usuario) {
  const agora = Math.floor(Date.now() / 1000);
  const cabecalho = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const corpo = base64url(
    JSON.stringify({
      sub: usuario.id,
      email: usuario.email,
      role: 'authenticated',
      aud: 'authenticated',
      iat: agora,
      exp: agora + UMA_HORA,
      session_id: crypto.randomUUID(),
    }),
  );
  const assinatura = crypto.createHmac('sha256', SEGREDO_JWT).update(`${cabecalho}.${corpo}`).digest('base64url');
  return `${cabecalho}.${corpo}.${assinatura}`;
}

function usuarioPublico(usuario) {
  return {
    id: usuario.id,
    aud: 'authenticated',
    role: 'authenticated',
    email: usuario.email,
    email_confirmed_at: '2026-01-01T00:00:00Z',
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: {},
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

function abrirSessao(usuario) {
  const access_token = criarJwt(usuario);
  const refresh_token = crypto.randomBytes(12).toString('hex');
  sessoes.set(access_token, usuario.id);
  renovacoes.set(refresh_token, usuario.id);
  return {
    access_token,
    token_type: 'bearer',
    expires_in: UMA_HORA,
    expires_at: Math.floor(Date.now() / 1000) + UMA_HORA,
    refresh_token,
    user: usuarioPublico(usuario),
  };
}

const tokenDaRequisicao = (req) => String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');

function usuarioDaRequisicao(req) {
  const id = sessoes.get(tokenDaRequisicao(req));
  return id ? USUARIOS.find((usuario) => usuario.id === id) : undefined;
}

/** O pedido veio do servidor do painel, com a chave do servidor? (ela ignora as regras por usuário) */
const ehOServidorDoPainel = (req) => tokenDaRequisicao(req) === CHAVE_DE_SERVICO_DE_TESTE;

function workspacesDoUsuario(usuario) {
  const diretos = PARTICIPACOES.filter((p) => p.user_id === usuario.id && p.status === 'active').map((p) => p.workspace_id);
  return [...new Set([...diretos, ...contasESuporteDoBanco.workspacesEmSuporte(usuario.id)])];
}

/** Entende os filtros simples do PostgREST: eq, neq, gte, gt, lte, lt, is.null e in. */
function passaNoFiltro(linha, coluna, expressao) {
  const valor = linha[coluna];
  if (expressao.startsWith('eq.')) return String(valor) === expressao.slice(3);
  if (expressao.startsWith('neq.')) return String(valor) !== expressao.slice(4);
  if (expressao.startsWith('gte.')) return valor != null && String(valor) >= expressao.slice(4);
  if (expressao.startsWith('gt.')) return valor != null && String(valor) > expressao.slice(3);
  if (expressao.startsWith('lte.')) return valor != null && String(valor) <= expressao.slice(4);
  if (expressao.startsWith('lt.')) return valor != null && String(valor) < expressao.slice(3);
  if (expressao === 'is.null') return valor === null || valor === undefined;
  if (expressao.startsWith('in.(') && expressao.endsWith(')')) {
    const itens = expressao
      .slice(4, -1)
      .split(',')
      .map((s) => s.trim().replace(/^"(.*)"$/, '$1'));
    return itens.includes(String(valor));
  }
  throw new Error(`Filtro não suportado pelo Supabase de mentira: ${coluna}=${expressao}`);
}

function lerCorpo(req) {
  return new Promise((resolve) => {
    let texto = '';
    req.on('data', (parte) => (texto += parte));
    req.on('end', () => {
      try {
        resolve(texto ? JSON.parse(texto) : {});
      } catch {
        resolve({});
      }
    });
  });
}

/** O corpo do pedido como veio (um arquivo), com um teto para não estourar a memória do teste. */
function lerArquivo(req, teto = 40 * 1024 * 1024) {
  return new Promise((resolve) => {
    const partes = [];
    let tamanho = 0;
    req.on('data', (parte) => {
      tamanho += parte.length;
      if (tamanho <= teto) partes.push(parte);
    });
    req.on('end', () => resolve({ dados: Buffer.concat(partes), tamanho }));
  });
}

function responder(res, status, corpo, cabecalhos = {}) {
  const texto = corpo === undefined ? '' : JSON.stringify(corpo);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...cabecalhos });
  res.end(texto);
}

const naoAutorizado = (res) => responder(res, 401, { code: 401, error_code: 'bad_jwt', msg: 'invalid JWT' });

async function rotasDeLogin(req, res, url) {
  if (req.method === 'POST' && url.pathname === '/auth/v1/token') {
    const corpo = await lerCorpo(req);
    const tipo = url.searchParams.get('grant_type');

    if (tipo === 'password') {
      const usuario = USUARIOS.find((u) => u.email === String(corpo.email ?? '').toLowerCase());
      if (!usuario || !contasESuporteDoBanco.verificarSenha(usuario, corpo.password)) {
        return responder(res, 400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
      }
      return responder(res, 200, abrirSessao(usuario));
    }

    if (tipo === 'refresh_token') {
      const id = renovacoes.get(corpo.refresh_token);
      const usuario = USUARIOS.find((u) => u.id === id);
      if (!usuario) {
        return responder(res, 400, { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' });
      }
      renovacoes.delete(corpo.refresh_token);
      return responder(res, 200, abrirSessao(usuario));
    }
  }

  if (req.method === 'GET' && url.pathname === '/auth/v1/user') {
    const usuario = usuarioDaRequisicao(req);
    return usuario ? responder(res, 200, usuarioPublico(usuario)) : naoAutorizado(res);
  }

  if (req.method === 'PUT' && url.pathname === '/auth/v1/user') {
    const usuario = usuarioDaRequisicao(req);
    if (!usuario) return naoAutorizado(res);
    const corpo = await lerCorpo(req);
    if (typeof corpo.password === 'string' && corpo.password.length >= 6) {
      contasESuporteDoBanco.atualizarSenha(usuario, corpo.password);
    }
    return responder(res, 200, usuarioPublico(usuario));
  }

  if (req.method === 'POST' && url.pathname === '/auth/v1/admin/users') {
    if (!ehOServidorDoPainel(req)) return responder(res, 403, { msg: 'Admin access required' });
    const corpo = await lerCorpo(req);
    const resCriar = contasESuporteDoBanco.criarUsuarioAdmin(corpo);
    if (resCriar.erro) return responder(res, resCriar.erro.status, resCriar.erro.corpo);
    return responder(res, 200, usuarioPublico(resCriar.usuario));
  }

  // Trocar a senha de um usuário pelo painel (a chave administrativa está no servidor).
  if (req.method === 'PUT' && url.pathname.startsWith('/auth/v1/admin/users/')) {
    if (!ehOServidorDoPainel(req)) return responder(res, 403, { msg: 'Admin access required' });
    const id = url.pathname.replace('/auth/v1/admin/users/', '');
    const corpo = await lerCorpo(req);
    const trocou = contasESuporteDoBanco.trocarSenhaAdmin(id, String(corpo.password ?? ''));
    if (!trocou) return responder(res, 404, { msg: 'User not found' });
    return responder(res, 200, { id });
  }

  if (req.method === 'DELETE' && url.pathname.startsWith('/auth/v1/admin/users/')) {
    if (!ehOServidorDoPainel(req)) return responder(res, 403, { msg: 'Admin access required' });
    const id = url.pathname.replace('/auth/v1/admin/users/', '');
    contasESuporteDoBanco.removerUsuarioAdmin(id);
    return responder(res, 200, {});
  }

  if (req.method === 'POST' && url.pathname === '/auth/v1/logout') {
    const token = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    sessoes.delete(token);
    res.writeHead(204);
    return res.end();
  }

  return responder(res, 404, { msg: `Rota de login não imitada: ${req.method} ${url.pathname}` });
}

const ESTADOS_DA_EVOLUTION = { open: 'connected', connecting: 'connecting', close: 'disconnected', closed: 'disconnected', error: 'error' };

/**
 * As ações dos chips, com as mesmas regras do banco de verdade: só o dono da empresa executa,
 * o limite de chips é respeitado e chip removido ("revoked") deixa de existir para as demais ações.
 */
function acoesDosChips(res, usuario, nome, corpo) {
  const erro = (status, code, message) => responder(res, status, { code, details: null, hint: null, message });
  const workspaceId = corpo.p_workspace_id;
  const ehDono = contasESuporteDoBanco.papelEfetivo(usuario, workspaceId) === 'owner';
  if (!ehDono) return erro(403, '42501', 'Workspace owner required');

  const chips = tabelas.instances;
  if (nome === 'create_my_evolution_instance') {
    const limite = WORKSPACES.find((w) => w.id === workspaceId)?.max_instances ?? 1;
    const emUso = chips.filter((chip) => chip.workspace_id === workspaceId && chip.status !== 'revoked').length;
    if (emUso >= limite) return erro(400, 'P0001', 'instance_limit_reached');
    const novo = {
      id: crypto.randomUUID(),
      workspace_id: workspaceId,
      display_name: String(corpo.p_display_name).trim(),
      purpose: corpo.p_purpose,
      engine: 'evolution',
      status: 'disconnected',
      connected_phone: null,
      is_enabled: false,
      provider_instance_name: corpo.p_provider_instance_name,
      created_at: new Date().toISOString(),
    };
    chips.push(novo);
    return responder(res, 200, { id: novo.id, provider_instance_name: novo.provider_instance_name, status: novo.status });
  }

  const chip = chips.find((item) => item.id === corpo.p_instance_id && item.workspace_id === workspaceId && item.status !== 'revoked');
  if (!chip) return erro(400, 'P0002', 'Instance not found');

  if (nome === 'update_my_instance_settings') {
    chip.display_name = String(corpo.p_display_name).trim();
    chip.purpose = corpo.p_purpose;
    return responder(res, 200, { id: chip.id, display_name: chip.display_name, purpose: chip.purpose });
  }
  if (nome === 'sync_my_evolution_instance') {
    const estado = ESTADOS_DA_EVOLUTION[corpo.p_provider_state];
    if (!estado) return erro(400, '22023', 'Unsupported provider state');
    chip.status = estado;
    if (estado === 'connected' && corpo.p_connected_phone) chip.connected_phone = corpo.p_connected_phone;
    return responder(res, 200, { id: chip.id, status: chip.status, connected_phone: chip.connected_phone, last_seen_at: null });
  }
  if (nome === 'rotate_my_evolution_webhook_token') {
    return responder(res, 200, { id: chip.id });
  }
  if (nome === 'remove_my_instance') {
    chip.status = 'revoked';
    chip.is_enabled = false;
    return responder(res, 200, { id: chip.id, provider_instance_name: chip.provider_instance_name });
  }
  return null;
}

const FUNCOES_DO_MOTOR_LOCAL = new Set([
  'create_my_local_executor_pairing',
  'rename_my_local_executor',
  'revoke_my_local_executor',
  'create_my_local_instance',
  'request_my_local_instance_action',
]);

function acoesDoMotorLocal(res, usuario, nome, corpo) {
  const erro = (status, code, message) => responder(res, status, { code, details: null, hint: null, message });
  const workspaceId = corpo.p_workspace_id;
  const ehDono = contasESuporteDoBanco.papelEfetivo(usuario, workspaceId) === 'owner';
  if (!ehDono) return erro(403, '42501', 'Workspace owner required');

  if (nome === 'create_my_local_executor_pairing') {
    const id = crypto.randomUUID();
    const agora = new Date().toISOString();
    const exp = new Date(Date.now() + 15 * 60_000).toISOString();
    const exec = {
      id,
      workspace_id: workspaceId,
      owner_user_id: usuario.id,
      display_name: String(corpo.p_display_name ?? '').trim(),
      status: 'pending_pair',
      platform: 'unknown',
      motor_version: null,
      last_seen_at: null,
      paired_at: null,
      revoked_at: null,
      created_at: agora,
    };
    tabelas.local_executors.push(exec);
    tabelas.local_executor_tokens.push({
      executor_id: id,
      workspace_id: workspaceId,
      pairing_code_sha256: corpo.p_code_sha256,
      pairing_expires_at: exp,
      token_sha256: null,
    });
    return responder(res, 200, { id, display_name: exec.display_name, status: exec.status, expires_at: exp });
  }

  if (nome === 'rename_my_local_executor') {
    const exec = tabelas.local_executors.find((e) => e.workspace_id === workspaceId && e.id === corpo.p_executor_id && e.status !== 'revoked');
    if (!exec) return erro(400, 'P0002', 'Executor not found');
    exec.display_name = String(corpo.p_display_name ?? '').trim();
    return responder(res, 200, { id: exec.id, display_name: exec.display_name });
  }

  if (nome === 'revoke_my_local_executor') {
    const exec = tabelas.local_executors.find((e) => e.workspace_id === workspaceId && e.id === corpo.p_executor_id && e.status !== 'revoked');
    if (!exec) return erro(400, 'P0002', 'Executor not found');
    exec.status = 'revoked';
    exec.revoked_at = new Date().toISOString();
    tabelas.local_executor_tokens = tabelas.local_executor_tokens.filter((t) => t.executor_id !== exec.id);
    for (const chip of tabelas.instances) {
      if (chip.workspace_id === workspaceId && chip.local_executor_id === exec.id && chip.status !== 'revoked') {
        chip.status = 'disconnected';
        chip.pairing_qr = null;
        chip.pairing_code = null;
      }
    }
    return responder(res, 200, { id: exec.id, status: exec.status });
  }

  if (nome === 'create_my_local_instance') {
    const limite = WORKSPACES.find((w) => w.id === workspaceId)?.max_instances ?? 1;
    const emUso = tabelas.instances.filter((c) => c.workspace_id === workspaceId && c.status !== 'revoked').length;
    if (emUso >= limite) return erro(400, 'P0001', 'instance_limit_reached');
    const exec = tabelas.local_executors.find((e) => e.workspace_id === workspaceId && e.id === corpo.p_executor_id && e.status !== 'revoked');
    if (!exec) return erro(400, 'P0002', 'Executor not found');
    const novo = {
      id: crypto.randomUUID(),
      workspace_id: workspaceId,
      display_name: String(corpo.p_display_name ?? '').trim(),
      purpose: corpo.p_purpose,
      engine: 'baileys',
      status: 'disconnected',
      connected_phone: null,
      is_enabled: false,
      provider_instance_name: null,
      local_executor_id: exec.id,
      pairing_qr: null,
      pairing_code: null,
      created_at: new Date().toISOString(),
    };
    tabelas.instances.push(novo);
    return responder(res, 200, { id: novo.id, display_name: novo.display_name, engine: novo.engine, local_executor_id: novo.local_executor_id });
  }

  if (nome === 'request_my_local_instance_action') {
    const chip = tabelas.instances.find((c) => c.workspace_id === workspaceId && c.id === corpo.p_instance_id && c.engine === 'baileys' && c.status !== 'revoked');
    if (!chip) return erro(400, 'P0002', 'Instance not found');
    const exec = tabelas.local_executors.find((e) => e.workspace_id === workspaceId && e.id === chip.local_executor_id && e.status !== 'revoked');
    if (!exec) return erro(400, 'P0001', 'executor_revoked');
    if (corpo.p_command_type === 'connect_qr' || corpo.p_command_type === 'connect_code') {
      chip.status = 'connecting';
      chip.pairing_qr = null;
      chip.pairing_code = null;
    } else if (corpo.p_command_type === 'disconnect') {
      chip.status = 'disconnected';
    }
    const cmd = {
      id: crypto.randomUUID(),
      workspace_id: workspaceId,
      executor_id: exec.id,
      instance_id: chip.id,
      command_type: corpo.p_command_type,
      payload: corpo.p_payload ?? {},
      status: 'pending',
      created_at: new Date().toISOString(),
    };
    tabelas.local_motor_commands.push(cmd);
    return responder(res, 200, { command_id: cmd.id, status: cmd.status });
  }

  return erro(404, 'PGRST202', `Função não imitada: ${nome}`);
}

/* -------------------------------------------------------------------------- */
/* Inbox                                                                      */
/* -------------------------------------------------------------------------- */

/** Sobe a cada mudança numa empresa; é o que a tela consulta para saber se precisa recarregar. */
const mudancas = new Map();
const anotarMudanca = (workspaceId) => mudancas.set(workspaceId, (mudancas.get(workspaceId) ?? 0) + 1);

/** Empresas com a IA pausada ("Pausar tudo"): empresa → quando foi pausada. */
const pausasDaIa = new Map();
const UMA_HORA_EM_MS = 60 * 60_000;

/** Como a IA está numa conversa, no formato que read_my_conversation devolve em conversation.ai. */
function iaDaConversa(conversa, chip) {
  const agora = Date.now();
  const ate = conversa.ai_paused_until && new Date(conversa.ai_paused_until).getTime() > agora ? conversa.ai_paused_until : null;
  const travada = conversa.automation_paused === true;
  return {
    chip_enabled: chip.is_enabled === true,
    workspace_paused: pausasDaIa.has(conversa.workspace_id),
    locked: travada,
    paused_until: travada ? null : ate,
    pause_reason: conversa.ai_pause_reason ?? null,
    handoff_at: conversa.ai_handoff_at ?? null,
    handoff_note: conversa.ai_handoff_note ?? null,
    working: conversa.ai_working === true,
  };
}

const ETAPAS_ABERTAS = ['new', 'ai', 'waiting_human', 'human', 'waiting_customer'];
const ETAPAS_QUE_ESPERAM = ['new', 'waiting_human', 'human'];
const FUNCOES_DA_INBOX = [
  'read_my_inbox',
  'read_my_conversation',
  'read_my_inbox_version',
  'read_my_inbox_channel',
  'start_my_text_message',
  'start_my_media_message',
  'start_my_workspace_resource_message',
  'finish_my_text_message',
  'transition_workspace_conversation',
];
/** Funções que só o servidor do painel chama (com a chave do servidor). */
const FUNCOES_DO_SERVIDOR = [
  'ingest_evolution_message',
  'begin_media_download',
  'complete_media_download',
  'pair_local_executor_by_code',
  'authenticate_local_executor_heartbeat',
  'claim_local_motor_commands',
  'report_local_instance_state',
  'complete_local_motor_command',
  'enqueue_workspace_admin_alert',
  'read_workspace_ai_keys_for_simulator',
];

const MB = 1024 * 1024;
const CAMINHO_DE_ENVIO = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/envios\/[a-zA-Z0-9_-]{16,80}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/;
const CAMINHO_DE_CAMPANHA = /^[0-9a-f-]{36}\/campanhas\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/;
const CAMINHO_DE_CATALOGO = /^[0-9a-f-]{36}\/catalogo\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/;
const CAMINHO_DE_AUDIO = /^[0-9a-f-]{36}\/audios\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/;

const fichaDoArquivo = (mensagemId) => tabelas.message_attachments.find((ficha) => ficha.message_id === mensagemId);
/** A ficha do arquivo no formato que previaDaMensagem entende. */
const anexoParaPrevia = (ficha) => (ficha ? { tipo: ficha.kind, voz: ficha.is_voice, nome: ficha.file_name } : null);

const limitar = (valor, padrao, maximo) => Math.min(Math.max(Number.isInteger(valor) ? valor : padrao, 1), maximo);

/** Igual ao banco de verdade: atualiza a conversa depois de uma mensagem nossa. */
function tocarConversaDepoisDoEnvio(conversa, texto, quando) {
  if (!conversa.last_message_at || quando >= conversa.last_message_at) conversa.last_message_preview = texto.slice(0, 300);
  if (!conversa.last_message_at || quando > conversa.last_message_at) conversa.last_message_at = quando;
  conversa.activity_at = conversa.last_message_at;
  conversa.unread_count = 0;
  if (ETAPAS_QUE_ESPERAM.includes(conversa.stage) || conversa.stage === 'ai') conversa.stage = 'waiting_customer';
  // Uma pessoa respondeu: a IA para nesta conversa por uma hora (o padrão do Motor de IA), como no banco de verdade.
  if (!conversa.automation_paused) conversa.ai_paused_until = new Date(Date.now() + UMA_HORA_EM_MS).toISOString();
  if (conversa.ai_pause_reason !== 'claimed') conversa.ai_pause_reason = 'human_reply';
  // O recado que a IA tinha deixado já foi atendido.
  conversa.ai_handoff_at = null;
  conversa.ai_handoff_note = null;
  conversa.ai_working = false;
}

/**
 * A IA da empresa: o resumo para o topo do painel, "Pausar tudo", retomar e o liga/desliga de cada chip.
 * As mesmas regras do banco de verdade: qualquer pessoa ativa da empresa lê e pausa; só o dono retoma e mexe nos chips;
 * para ligar a IA num chip é preciso a chave do provedor principal e uma base de treinamento.
 */
const FUNCOES_DO_ATENDENTE = ['read_my_ai_overview', 'pause_my_ai', 'resume_my_ai', 'set_my_instance_ai'];

function acoesDoAtendente(res, usuario, nome, corpo) {
  const erro = (status, code, message) => responder(res, status, { code, details: null, hint: null, message });
  const workspaceId = corpo.p_workspace_id;
  const papel = contasESuporteDoBanco.papelEfetivo(usuario, workspaceId);
  const ehDono = papel === 'owner';
  const chips = tabelas.instances.filter((chip) => chip.workspace_id === workspaceId && chip.status !== 'revoked');

  if (nome === 'read_my_ai_overview') {
    if (!papel) return erro(403, '42501', 'Workspace membership required');
    return responder(res, 200, {
      paused: pausasDaIa.has(workspaceId),
      paused_at: pausasDaIa.get(workspaceId) ?? null,
      can_resume: ehDono,
      can_switch_chips: ehDono,
      missing: iaDoBanco.faltaParaAIa(workspaceId),
      chips_enabled: chips.filter((chip) => chip.is_enabled).length,
      chips_answering: chips.filter((chip) => chip.is_enabled && chip.status === 'connected').length,
    });
  }
  if (nome === 'pause_my_ai') {
    if (!papel) return erro(403, '42501', 'Workspace membership required');
    const mudou = !pausasDaIa.has(workspaceId);
    if (mudou) pausasDaIa.set(workspaceId, new Date().toISOString());
    anotarMudanca(workspaceId);
    return responder(res, 200, { paused: true, changed: mudou });
  }
  if (nome === 'resume_my_ai') {
    if (!ehDono) return erro(403, '42501', 'Workspace owner required');
    const mudou = pausasDaIa.delete(workspaceId);
    anotarMudanca(workspaceId);
    return responder(res, 200, { paused: false, changed: mudou });
  }
  if (nome === 'set_my_instance_ai') {
    if (!ehDono) return erro(403, '42501', 'Workspace owner required');
    if (typeof corpo.p_enabled !== 'boolean') return erro(400, '22023', 'Invalid value');
    const chip = chips.find((item) => item.id === corpo.p_instance_id);
    if (!chip) return erro(400, 'P0002', 'Instance not found');
    if (chip.is_enabled === corpo.p_enabled) return responder(res, 200, { id: chip.id, is_enabled: chip.is_enabled, changed: false });
    if (corpo.p_enabled) {
      if (chip.engine !== 'evolution') return erro(400, 'P0001', 'instance_unavailable');
      const falta = iaDoBanco.faltaParaAIa(workspaceId, chip.id);
      if (falta) return erro(400, 'P0001', falta);
    }
    chip.is_enabled = corpo.p_enabled;
    anotarMudanca(workspaceId);
    return responder(res, 200, { id: chip.id, is_enabled: chip.is_enabled, changed: true });
  }
  return erro(404, 'PGRST202', `Função não imitada: ${nome}`);
}

/**
 * As funções da Inbox, com as mesmas regras e as mesmas respostas do banco de verdade
 * (supabase/migrations, testadas em supabase/tests/conversa.test.ts e inbox.test.ts).
 * Qualquer pessoa ativa da empresa pode usar.
 */
function acoesDaInbox(res, usuario, nome, corpo) {
  const erro = (status, code, message) => responder(res, status, { code, details: null, hint: null, message });
  const workspaceId = corpo.p_workspace_id;
  const participa = contasESuporteDoBanco.papelEfetivo(usuario, workspaceId) !== null;

  if (nome === 'read_my_inbox_version') {
    if (!participa) return responder(res, 200, '');
    const naoLidas = tabelas.conversations
      .filter((conversa) => conversa.workspace_id === workspaceId)
      .reduce((soma, conversa) => soma + (conversa.unread_count ?? 0), 0);
    return responder(res, 200, `${mudancas.get(workspaceId) ?? 0}|${naoLidas}`);
  }
  if (nome === 'read_my_inbox_channel') {
    return responder(res, 200, null);
  }
  if (!participa) return erro(403, '42501', 'Workspace membership required');

  const daEmpresa = (tabela) => tabelas[tabela].filter((linha) => linha.workspace_id === workspaceId);
  const contatoDe = (conversa) => daEmpresa('contacts').find((contato) => contato.id === conversa.contact_id) ?? {};
  const chipDe = (conversa) => daEmpresa('instances').find((chip) => chip.id === conversa.instance_id) ?? {};

  if (nome === 'read_my_inbox') {
    let conversas = daEmpresa('conversations');
    if (corpo.p_instance_id) conversas = conversas.filter((conversa) => conversa.instance_id === corpo.p_instance_id);
    const doChip = conversas;

    const busca = String(corpo.p_search ?? '').trim();
    if (busca) {
      if (busca.length > 80) return erro(400, '22023', 'Search text too long');
      const procurado = busca.toLowerCase();
      const telefones = (corpo.p_phones ?? []).filter((trecho) => /^[0-9]{4,20}$/.test(trecho));
      conversas = conversas.filter((conversa) => {
        if (conversa.stage === 'archived') return false;
        const contato = contatoDe(conversa);
        return (
          String(contato.display_name ?? '').toLowerCase().includes(procurado) ||
          String(conversa.last_message_preview ?? '').toLowerCase().includes(procurado) ||
          telefones.some((trecho) => String(contato.phone_e164 ?? '').includes(trecho))
        );
      });
    } else {
      const filtros = {
        open: (conversa) => ETAPAS_ABERTAS.includes(conversa.stage),
        unread: (conversa) => conversa.unread_count > 0 && ETAPAS_ABERTAS.includes(conversa.stage),
        waiting: (conversa) => ETAPAS_QUE_ESPERAM.includes(conversa.stage),
        resolved: (conversa) => conversa.stage === 'resolved',
        archived: (conversa) => conversa.stage === 'archived',
        // Vencidos: o combinado já passou da hora e a conversa continua aberta.
        reminders: (conversa) =>
          Boolean(conversa.follow_up_at) &&
          String(conversa.follow_up_at) <= new Date().toISOString() &&
          !['resolved', 'archived'].includes(conversa.stage),
      };
      const filtro = filtros[corpo.p_view ?? 'open'];
      if (!filtro) return erro(400, '22023', 'Unsupported inbox view');
      conversas = conversas.filter(filtro);
    }

    conversas = [...conversas].sort(
      (a, b) =>
        Number(Boolean(b.is_pinned)) - Number(Boolean(a.is_pinned)) ||
        String(b.activity_at).localeCompare(String(a.activity_at)) ||
        String(b.id).localeCompare(String(a.id)),
    );
    const limite = limitar(corpo.p_limit, 50, 200);
    return responder(res, 200, {
      conversations: conversas.slice(0, limite).map((conversa) => crmDoBanco.enriquecerConversaParaLista(conversa, contatoDe(conversa), chipDe(conversa))),
      has_more: conversas.length > limite,
      counts: {
        unread: doChip.filter((conversa) => conversa.unread_count > 0 && ETAPAS_ABERTAS.includes(conversa.stage)).length,
        waiting: doChip.filter((conversa) => ETAPAS_QUE_ESPERAM.includes(conversa.stage)).length,
      },
      archived_count: doChip.filter((conversa) => conversa.stage === 'archived').length,
    });
  }

  if (nome === 'read_my_conversation') {
    const conversa = daEmpresa('conversations').find((item) => item.id === corpo.p_conversation_id);
    if (!conversa) return responder(res, 200, null);
    const contato = contatoDe(conversa);
    const chip = chipDe(conversa);
    const limite = limitar(corpo.p_message_limit, 200, 1000);
    const mensagens = daEmpresa('messages')
      .filter((mensagem) => mensagem.conversation_id === conversa.id)
      .sort(
        (a, b) =>
          String(b.occurred_at).localeCompare(String(a.occurred_at)) ||
          String(b.created_at).localeCompare(String(a.created_at)) ||
          String(b.id).localeCompare(String(a.id)),
      );
    return responder(res, 200, {
      conversation: {
        id: conversa.id,
        stage: conversa.stage,
        crm_stage: conversa.crm_stage ?? 'novo',
        deal_value: Number(conversa.deal_value ?? 0),
        deal_status: conversa.deal_status ?? 'open',
        deal_lost_reason: conversa.deal_lost_reason ?? null,
        is_pinned: Boolean(conversa.is_pinned),
        follow_up_at: conversa.follow_up_at ?? null,
        unread_count: conversa.unread_count ?? 0,
        automation_paused: conversa.automation_paused ?? false,
        // Rodada de 24/11: silenciada, quem atende e quando o cliente falou pela última vez.
        is_muted: Boolean(conversa.is_muted),
        assigned_label: conversa.assigned_label ?? null,
        assigned_user_id: conversa.assigned_user_id ?? null,
        last_inbound_at: crmDoBanco.ultimaDoCliente(conversa),
        created_at: conversa.created_at,
        last_message_at: conversa.last_message_at ?? null,
        contact: crmDoBanco.enriquecerContatoNaConversa(conversa, contato),
        instance: { id: chip.id, display_name: chip.display_name, status: chip.status, engine: chip.engine },
        ai: iaDaConversa(conversa, chip),
      },
      ...crmDoBanco.extrasDaConversa(conversa, usuario),
      messages: mensagens
        .slice(0, limite)
        .reverse()
        .map((mensagem) => {
          const ficha = fichaDoArquivo(mensagem.id);
          const citacao = crmDoBanco.citacaoDaMensagem(conversa, mensagem.id);
          return {
            id: mensagem.id,
            direction: mensagem.direction,
            actor_type: mensagem.actor_type,
            status: mensagem.status,
            body_text: mensagem.body_text,
            occurred_at: mensagem.occurred_at,
            created_at: mensagem.created_at,
            from_panel: Boolean(mensagem.sent_by),
            mine: mensagem.sent_by === usuario.id,
            reply_to_message_id: citacao.reply_to_message_id,
            reply_to: citacao.reply_to,
            attachment: ficha
              ? {
                  kind: ficha.kind,
                  content_type: ficha.content_type,
                  byte_size: ficha.byte_size,
                  file_name: ficha.file_name,
                  duration_seconds: ficha.duration_seconds,
                  width: ficha.width,
                  height: ficha.height,
                  is_voice: ficha.is_voice,
                  object_key: ficha.object_key,
                  status: ficha.storage_status,
                }
              : null,
          };
        }),
      has_more: mensagens.length > limite,
    });
  }

  if (nome === 'start_my_text_message') {
    const texto = String(corpo.p_body_text ?? '').trim();
    if (texto.length < 1 || texto.length > 4096) return erro(400, '22023', 'Invalid message text');
    if (typeof corpo.p_idempotency_key !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(corpo.p_idempotency_key)) {
      return erro(400, '22023', 'Invalid idempotency key');
    }
    const conversa = daEmpresa('conversations').find((item) => item.id === corpo.p_conversation_id);
    if (!conversa) return erro(400, 'P0002', 'Conversation not found');

    const repetida = daEmpresa('messages').find((mensagem) => mensagem.idempotency_key === corpo.p_idempotency_key);
    if (repetida) {
      return responder(res, 200, { message_id: repetida.id, status: repetida.status, already_exists: true, body_text: repetida.body_text });
    }
    if (['resolved', 'archived'].includes(conversa.stage)) return erro(400, 'P0001', 'conversation_closed');

    const chip = chipDe(conversa);
    if (!chip.id || chip.engine !== 'evolution' || chip.status === 'revoked' || !chip.provider_instance_name) {
      return erro(400, 'P0001', 'instance_unavailable');
    }
    if (chip.status !== 'connected') return erro(400, 'P0001', 'instance_not_connected');

    const contato = contatoDe(conversa);
    if (!contato.id || contato.erased_at || !/^[1-9][0-9]{5,19}@s[.]whatsapp[.]net$/.test(String(contato.external_user_id ?? ''))) {
      return erro(400, 'P0001', 'contact_unreachable');
    }

    const agora = new Date().toISOString();
    const nova = {
      id: crypto.randomUUID(),
      workspace_id: workspaceId,
      conversation_id: conversa.id,
      instance_id: chip.id,
      provider_message_id: null,
      idempotency_key: corpo.p_idempotency_key,
      direction: 'outbound',
      source_engine: 'evolution',
      actor_type: 'human',
      status: 'sending',
      body_text: texto,
      // "Responder citando": o vínculo com a mensagem citada.
      reply_to_message_id: corpo.p_reply_to_message_id ?? null,
      occurred_at: agora,
      created_at: agora,
      sent_by: usuario.id,
    };
    tabelas.messages.push(nova);
    return responder(res, 200, {
      message_id: nova.id,
      status: nova.status,
      already_exists: false,
      provider_instance_name: chip.provider_instance_name,
      recipient: contato.external_user_id,
      body_text: texto,
    });
  }

  if (nome === 'start_my_media_message' || nome === 'start_my_workspace_resource_message') {
    const ehRecurso = nome === 'start_my_workspace_resource_message';
    const legenda = String(corpo.p_caption ?? '').trim() || null;
    if (typeof corpo.p_idempotency_key !== 'string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(corpo.p_idempotency_key)) {
      return erro(400, '22023', 'Invalid idempotency key');
    }
    if (!['image', 'audio', 'video', 'document'].includes(corpo.p_kind)) return erro(400, '22023', 'Invalid media kind');
    if ((legenda?.length ?? 0) > 1024 || (corpo.p_kind === 'audio' && legenda)) return erro(400, '22023', 'Invalid caption');

    const conversa = daEmpresa('conversations').find((item) => item.id === corpo.p_conversation_id);
    if (!conversa) return erro(400, 'P0002', 'Conversation not found');
    const repetida = daEmpresa('messages').find((mensagem) => mensagem.idempotency_key === corpo.p_idempotency_key);
    if (repetida) return responder(res, 200, { message_id: repetida.id, status: repetida.status, already_exists: true });
    if (['resolved', 'archived'].includes(conversa.stage)) return erro(400, 'P0001', 'conversation_closed');

    const chip = chipDe(conversa);
    if (!chip.id || chip.engine !== 'evolution' || chip.status === 'revoked' || !chip.provider_instance_name) {
      return erro(400, 'P0001', 'instance_unavailable');
    }
    if (chip.status !== 'connected') return erro(400, 'P0001', 'instance_not_connected');
    const contato = contatoDe(conversa);
    if (!contato.id || contato.erased_at || !/^[1-9][0-9]{5,19}@s[.]whatsapp[.]net$/.test(String(contato.external_user_id ?? ''))) {
      return erro(400, 'P0001', 'contact_unreachable');
    }

    const caminho = String(corpo.p_object_key ?? '');
    if (
      ehRecurso
        ? !(
            (CAMINHO_DE_ENVIO.test(caminho) && caminho.startsWith(`${workspaceId}/${conversa.id}/envios/`)) ||
            CAMINHO_DE_CATALOGO.test(caminho) ||
            CAMINHO_DE_AUDIO.test(caminho)
          ) || !caminho.startsWith(`${workspaceId}/`)
        : !CAMINHO_DE_ENVIO.test(caminho) || !caminho.startsWith(`${workspaceId}/${conversa.id}/envios/${corpo.p_idempotency_key}/`)
    ) {
      return erro(400, '22023', 'Invalid media path');
    }
    const guardado = deposito.get(caminho);
    if (!guardado) return erro(400, 'P0001', 'media_not_uploaded');
    const tamanho = guardado.dados.length;
    const conteudo = String(guardado.conteudo ?? '').split(';')[0].trim().toLowerCase() || 'application/octet-stream';
    if (tamanho < 1) return erro(400, 'P0001', 'media_empty');
    if (tamanho > (corpo.p_kind === 'document' ? 25 : 16) * MB) return erro(400, 'P0001', 'media_too_large');
    if (
      (corpo.p_kind === 'image' && !['image/jpeg', 'image/png', 'image/webp'].includes(conteudo)) ||
      (corpo.p_kind === 'video' && conteudo !== 'video/mp4') ||
      (corpo.p_kind === 'audio' && !conteudo.startsWith('audio/'))
    ) {
      return erro(400, 'P0001', 'media_type_mismatch');
    }

    const agora = new Date().toISOString();
    const nomeDoArquivo = String(corpo.p_file_name ?? '').trim().slice(0, 200) || null;
    const nova = {
      id: crypto.randomUUID(),
      workspace_id: workspaceId,
      conversation_id: conversa.id,
      instance_id: chip.id,
      provider_message_id: null,
      idempotency_key: corpo.p_idempotency_key,
      direction: 'outbound',
      source_engine: 'evolution',
      actor_type: 'human',
      status: 'sending',
      body_text: legenda,
      media_object_key: caminho,
      occurred_at: agora,
      created_at: agora,
      sent_by: usuario.id,
    };
    tabelas.messages.push(nova);
    const inteiroEntre = (valor, minimo, maximo) => (Number.isInteger(valor) && valor >= minimo && valor <= maximo ? valor : null);
    tabelas.message_attachments.push({
      id: crypto.randomUUID(),
      workspace_id: workspaceId,
      message_id: nova.id,
      object_key: caminho,
      kind: corpo.p_kind,
      content_type: conteudo,
      byte_size: tamanho,
      file_name: nomeDoArquivo,
      duration_seconds: inteiroEntre(corpo.p_duration_seconds, 0, 86400),
      width: inteiroEntre(corpo.p_width, 1, 20000),
      height: inteiroEntre(corpo.p_height, 1, 20000),
      is_voice: corpo.p_kind === 'audio',
      storage_status: 'stored',
    });
    return responder(res, 200, {
      message_id: nova.id,
      status: nova.status,
      already_exists: false,
      provider_instance_name: chip.provider_instance_name,
      recipient: contato.external_user_id,
      object_key: caminho,
      kind: corpo.p_kind,
      content_type: conteudo,
      byte_size: tamanho,
      file_name: nomeDoArquivo,
      caption: legenda,
    });
  }

  if (nome === 'finish_my_text_message') {
    if (!['sent', 'failed', 'uncertain'].includes(corpo.p_outcome)) return erro(400, '22023', 'Invalid outcome');
    const mensagem = daEmpresa('messages').find((item) => item.id === corpo.p_message_id && item.direction === 'outbound');
    if (!mensagem) return erro(400, 'P0002', 'Message not found');
    const semMudanca = () => responder(res, 200, { message_id: mensagem.id, status: mensagem.status, changed: false });

    if (mensagem.status === 'sent') {
      if (corpo.p_outcome === 'sent' && corpo.p_provider_message_id) mensagem.provider_message_id = corpo.p_provider_message_id;
      return semMudanca();
    }
    const emAberto = ['sending', 'awaiting_human_confirmation'].includes(mensagem.status);
    if (!emAberto || (mensagem.status === 'awaiting_human_confirmation' && corpo.p_outcome === 'uncertain')) return semMudanca();

    mensagem.status = { sent: 'sent', failed: 'failed', uncertain: 'awaiting_human_confirmation' }[corpo.p_outcome];
    if (corpo.p_outcome === 'sent' && corpo.p_provider_message_id) mensagem.provider_message_id = corpo.p_provider_message_id;
    const conversa = daEmpresa('conversations').find((item) => item.id === mensagem.conversation_id);
    if (conversa && mensagem.status === 'sent') {
      tocarConversaDepoisDoEnvio(conversa, previaDaMensagem(mensagem.body_text, anexoParaPrevia(fichaDoArquivo(mensagem.id))), mensagem.occurred_at);
    }
    anotarMudanca(workspaceId);
    return responder(res, 200, { message_id: mensagem.id, status: mensagem.status, changed: true });
  }

  if (nome === 'transition_workspace_conversation') {
    const conversa = daEmpresa('conversations').find((item) => item.id === corpo.p_conversation_id);
    if (!conversa) return erro(400, 'P0002', 'Conversation not found');

    if (corpo.p_action === 'claim') {
      if (['resolved', 'archived'].includes(conversa.stage)) return erro(400, '22023', 'Conversation is not active');
      if (conversa.assigned_user_id && conversa.assigned_user_id !== usuario.id) {
        return erro(400, '22023', 'Conversation is assigned to another teammate');
      }
      Object.assign(conversa, {
        stage: 'human',
        automation_paused: true,
        ai_pause_reason: 'claimed',
        ai_paused_until: null,
        ai_working: false,
        assigned_user_id: usuario.id,
        assigned_label: 'Atendente',
      });
    } else if (corpo.p_action === 'release') {
      // Devolver para a IA: ela volta a responder a partir da próxima mensagem do contato.
      if (['resolved', 'archived'].includes(conversa.stage)) return erro(400, '22023', 'Conversation is not active');
      Object.assign(conversa, {
        automation_paused: false,
        ai_paused_until: null,
        ai_pause_reason: null,
        ai_handoff_at: null,
        ai_handoff_note: null,
        assigned_user_id: null,
        assigned_label: null,
      });
    } else if (corpo.p_action === 'resolve') {
      if (conversa.stage === 'archived') return erro(400, '22023', 'Archived conversation cannot be resolved again');
      Object.assign(conversa, { stage: 'resolved', automation_paused: true, unread_count: 0 });
    } else if (corpo.p_action === 'reopen') {
      if (conversa.stage !== 'resolved') return erro(400, '22023', 'Conversation is not resolved');
      const outraAberta = daEmpresa('conversations').some(
        (outra) =>
          outra.id !== conversa.id &&
          outra.contact_id === conversa.contact_id &&
          outra.instance_id === conversa.instance_id &&
          !['resolved', 'archived'].includes(outra.stage),
      );
      if (outraAberta) return erro(400, 'P0001', 'another_open_conversation');
      conversa.stage = 'human';
    } else if (corpo.p_action === 'mark_read') {
      conversa.unread_count = 0;
    } else {
      return erro(400, '22023', 'Unsupported conversation action');
    }
    anotarMudanca(workspaceId);
    return responder(res, 200, {
      id: conversa.id,
      stage: conversa.stage,
      assigned_user_id: conversa.assigned_user_id ?? null,
      assigned_label: conversa.assigned_label ?? null,
      automation_paused: conversa.automation_paused ?? false,
      unread_count: conversa.unread_count ?? 0,
      updated_at: new Date().toISOString(),
    });
  }

  return erro(404, 'PGRST202', `Função não imitada: ${nome}`);
}

/**
 * O que o servidor do painel faz, com a chave do servidor, quando chega um aviso da Evolution:
 * gravar a mensagem e, se ela trouxe um arquivo, reservar e anotar a busca dele.
 * (As regras de verdade estão em supabase/migrations e são testadas em supabase/tests/midia.test.ts.)
 */
function acoesDoServidor(res, nome, corpo) {
  if (nome === 'pair_local_executor_by_code') {
    const tok = tabelas.local_executor_tokens.find(
      (t) => t.pairing_code_sha256 && t.pairing_code_sha256 === corpo.p_code_sha256,
    );
    if (!tok) return responder(res, 200, { result: 'invalid_or_expired' });
    const exec = tabelas.local_executors.find((e) => e.id === tok.executor_id && e.status === 'pending_pair');
    if (!exec) return responder(res, 200, { result: 'invalid_or_expired' });
    const agora = new Date().toISOString();
    exec.status = 'active';
    exec.platform = corpo.p_platform || 'linux';
    exec.motor_version = corpo.p_version || null;
    exec.paired_at = agora;
    exec.last_seen_at = agora;
    tok.pairing_code_sha256 = null;
    tok.token_sha256 = corpo.p_token_sha256;
    return responder(res, 200, {
      result: 'paired',
      executor_id: exec.id,
      workspace_id: exec.workspace_id,
      display_name: exec.display_name,
      platform: exec.platform,
      motor_version: exec.motor_version,
    });
  }

  if (nome === 'authenticate_local_executor_heartbeat') {
    const tok = tabelas.local_executor_tokens.find((t) => t.token_sha256 && t.token_sha256 === corpo.p_token_sha256);
    const exec = tok ? tabelas.local_executors.find((e) => e.id === tok.executor_id && e.status !== 'revoked') : null;
    if (!exec) return responder(res, 200, { result: 'unauthorized' });
    exec.status = 'active';
    exec.last_seen_at = new Date().toISOString();
    if (corpo.p_platform) exec.platform = corpo.p_platform;
    if (corpo.p_version) exec.motor_version = corpo.p_version;
    return responder(res, 200, { result: 'ok', executor_id: exec.id, workspace_id: exec.workspace_id });
  }

  if (nome === 'claim_local_motor_commands') {
    const tok = tabelas.local_executor_tokens.find((t) => t.token_sha256 && t.token_sha256 === corpo.p_token_sha256);
    const exec = tok ? tabelas.local_executors.find((e) => e.id === tok.executor_id && e.status !== 'revoked') : null;
    if (!exec) return responder(res, 200, { result: 'unauthorized' });
    const comandos = tabelas.local_motor_commands.filter((c) => c.executor_id === exec.id && c.status === 'pending');
    for (const c of comandos) c.status = 'leased';
    return responder(res, 200, { result: 'ok', commands: comandos });
  }

  if (nome === 'report_local_instance_state') {
    const tok = tabelas.local_executor_tokens.find((t) => t.token_sha256 && t.token_sha256 === corpo.p_token_sha256);
    const exec = tok ? tabelas.local_executors.find((e) => e.id === tok.executor_id && e.status !== 'revoked') : null;
    if (!exec) return responder(res, 200, { result: 'unauthorized' });
    const chip = tabelas.instances.find((c) => c.id === corpo.p_instance_id && c.local_executor_id === exec.id && c.status !== 'revoked');
    if (!chip) return responder(res, 200, { result: 'instance_not_found' });
    chip.status = corpo.p_status;
    if (corpo.p_connected_phone !== undefined) chip.connected_phone = corpo.p_connected_phone;
    if (corpo.p_pairing_qr !== undefined) chip.pairing_qr = corpo.p_pairing_qr;
    if (corpo.p_pairing_code !== undefined) chip.pairing_code = corpo.p_pairing_code;
    return responder(res, 200, { result: 'ok', status: chip.status });
  }

  if (nome === 'complete_local_motor_command') {
    const tok = tabelas.local_executor_tokens.find((t) => t.token_sha256 && t.token_sha256 === corpo.p_token_sha256);
    const exec = tok ? tabelas.local_executors.find((e) => e.id === tok.executor_id && e.status !== 'revoked') : null;
    if (!exec) return responder(res, 200, { result: 'unauthorized' });
    const cmd = tabelas.local_motor_commands.find((c) => c.id === corpo.p_command_id && c.executor_id === exec.id);
    if (cmd) cmd.status = corpo.p_outcome === 'succeeded' || corpo.p_outcome === 'sent' ? 'succeeded' : 'failed';
    return responder(res, 200, { result: 'ok' });
  }

  if (nome === 'ingest_evolution_message') {
    const chip = tabelas.instances.find(
      (item) => item.provider_instance_name === corpo.p_instance_name && item.engine === 'evolution' && item.status !== 'revoked',
    );
    const segredo = SEGREDOS_DOS_AVISOS[corpo.p_instance_name];
    const resumoCerto = segredo ? crypto.createHash('sha256').update(segredo).digest('hex') : null;
    if (!chip || !resumoCerto || corpo.p_token_sha256 !== resumoCerto) return responder(res, 200, { result: 'unauthorized' });

    const marca = `${chip.id}:${corpo.p_event_id}`;
    if (avisosRecebidos.has(marca)) return responder(res, 200, { result: 'duplicate' });
    avisosRecebidos.add(marca);

    const texto = String(corpo.p_body_text ?? '').trim() || null;
    const midia = corpo.p_media && typeof corpo.p_media === 'object' && !Array.isArray(corpo.p_media) ? corpo.p_media : null;
    if (!/^[1-9][0-9]{5,19}@s[.]whatsapp[.]net$/.test(String(corpo.p_sender_jid ?? '')) || (!texto && !midia)) {
      return responder(res, 200, { result: 'ignored' });
    }

    const workspaceId = chip.workspace_id;
    const deMim = corpo.p_from_me === true;
    const quando = corpo.p_occurred_at ?? new Date().toISOString();
    const agora = new Date().toISOString();

    let contato = tabelas.contacts.find(
      (item) => item.workspace_id === workspaceId && item.instance_id === chip.id && item.external_user_id === corpo.p_sender_jid && !item.erased_at,
    );
    if (!contato) {
      contato = {
        workspace_id: workspaceId,
        id: crypto.randomUUID(),
        instance_id: chip.id,
        display_name: deMim ? '' : String(corpo.p_push_name ?? '').trim().slice(0, 160),
        phone_e164: `+${String(corpo.p_sender_jid).split('@')[0]}`,
        external_user_id: corpo.p_sender_jid,
        erased_at: null,
        created_at: agora,
      };
      tabelas.contacts.push(contato);
    }
    let conversa = tabelas.conversations
      .filter((item) => item.workspace_id === workspaceId && item.contact_id === contato.id && item.instance_id === chip.id && ETAPAS_ABERTAS.includes(item.stage))
      .sort((a, b) => String(b.activity_at).localeCompare(String(a.activity_at)))[0];
    if (!conversa) {
      conversa = {
        workspace_id: workspaceId,
        id: crypto.randomUUID(),
        contact_id: contato.id,
        instance_id: chip.id,
        stage: deMim ? 'waiting_customer' : 'new',
        unread_count: 0,
        automation_paused: false,
        last_message_at: null,
        last_message_preview: null,
        activity_at: quando,
        created_at: agora,
      };
      tabelas.conversations.push(conversa);
    }

    const mensagemId = crypto.randomUUID();
    let ficha = null;
    if (midia) {
      const tipo = ['image', 'audio', 'video', 'document', 'sticker'].includes(midia.kind) ? midia.kind : 'document';
      const nomeDoArquivo = String(midia.file_name ?? '').trim().slice(0, 200) || null;
      const nomeSeguro =
        (nomeDoArquivo ?? '')
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, '-')
          .replace(/^[-._]+|[-._]+$/g, '')
          .slice(0, 100) || { image: 'foto', video: 'video', audio: 'audio', sticker: 'figurinha' }[tipo] || 'documento';
      const tamanho = Number.isInteger(midia.size) && midia.size >= 0 ? midia.size : 0;
      const inteiroEntre = (valor, minimo, maximo) => (Number.isInteger(valor) && valor >= minimo && valor <= maximo ? valor : null);
      ficha = {
        id: crypto.randomUUID(),
        workspace_id: workspaceId,
        message_id: mensagemId,
        object_key: `${workspaceId}/${conversa.id}/${mensagemId}/${nomeSeguro}`,
        kind: tipo,
        content_type: /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(String(midia.mime ?? '')) ? midia.mime : 'application/octet-stream',
        byte_size: tamanho,
        file_name: nomeDoArquivo,
        duration_seconds: inteiroEntre(midia.duration, 0, 86400),
        width: inteiroEntre(midia.width, 1, 20000),
        height: inteiroEntre(midia.height, 1, 20000),
        is_voice: midia.voice === true,
        storage_status: tamanho > 25 * MB ? 'too_large' : 'pending',
      };
      tabelas.message_attachments.push(ficha);
    }
    tabelas.messages.push({
      id: mensagemId,
      workspace_id: workspaceId,
      conversation_id: conversa.id,
      instance_id: chip.id,
      provider_message_id: corpo.p_event_id,
      idempotency_key: null,
      direction: deMim ? 'outbound' : 'inbound',
      source_engine: 'evolution',
      actor_type: deMim ? 'human' : 'contact',
      status: deMim ? 'sent' : 'received',
      body_text: texto,
      media_object_key: ficha?.object_key ?? null,
      occurred_at: quando,
      created_at: agora,
      sent_by: null,
    });

    const previa = previaDaMensagem(texto, anexoParaPrevia(ficha));
    if (deMim) {
      tocarConversaDepoisDoEnvio(conversa, previa, quando);
    } else {
      if (!conversa.last_message_at || quando >= conversa.last_message_at) conversa.last_message_preview = previa;
      if (!conversa.last_message_at || quando > conversa.last_message_at) conversa.last_message_at = quando;
      conversa.activity_at = conversa.last_message_at;
      conversa.unread_count = (conversa.unread_count ?? 0) + 1;
      if (conversa.stage === 'waiting_customer') conversa.stage = 'human';
    }
    anotarMudanca(workspaceId);
    return responder(res, 200, {
      result: 'accepted',
      workspace_id: workspaceId,
      instance_id: chip.id,
      contact_id: contato.id,
      conversation_id: conversa.id,
      message_id: mensagemId,
      direction: deMim ? 'outbound' : 'inbound',
      adopted: false,
      media: ficha ? { object_key: ficha.object_key, status: ficha.storage_status } : null,
    });
  }

  if (nome === 'enqueue_workspace_admin_alert') {
    campanhasSegurancaDoBanco.registrarAlerta(corpo);
    // Contrato real da RPC para fila local; o dublê registra a intenção, não entrega.
    return responder(res, 200, { result: 'queued_local', delivery_id: crypto.randomUUID(), command_id: crypto.randomUUID() });
  }

  if (nome === 'read_workspace_ai_keys_for_simulator') {
    return responder(res, 200, iaDoBanco.chavesDoWorkspace(String(corpo?.p_workspace_id ?? '')));
  }

  const ficha = tabelas.message_attachments.find((item) => item.workspace_id === corpo.p_workspace_id && item.message_id === corpo.p_message_id);

  if (nome === 'begin_media_download') {
    if (!ficha) return responder(res, 200, { claimed: false, reason: 'not_found' });
    if (!['pending', 'failed'].includes(ficha.storage_status)) return responder(res, 200, { claimed: false, reason: ficha.storage_status });
    const mensagem = tabelas.messages.find((item) => item.id === ficha.message_id);
    const conversa = tabelas.conversations.find((item) => item.id === mensagem?.conversation_id);
    const contato = tabelas.contacts.find((item) => item.id === conversa?.contact_id);
    const chip = tabelas.instances.find((item) => item.id === mensagem?.instance_id);
    if (!mensagem?.provider_message_id || !chip?.provider_instance_name || chip.engine !== 'evolution' || chip.status === 'revoked') {
      return responder(res, 200, { claimed: false, reason: 'unavailable' });
    }
    ficha.storage_status = 'pending';
    return responder(res, 200, {
      claimed: true,
      object_key: ficha.object_key,
      kind: ficha.kind,
      content_type: ficha.content_type,
      provider_instance_name: chip.provider_instance_name,
      provider_message_id: mensagem.provider_message_id,
      remote_jid: contato?.external_user_id ?? null,
      from_me: mensagem.direction === 'outbound',
    });
  }

  if (nome === 'complete_media_download') {
    if (!['stored', 'failed', 'too_large'].includes(corpo.p_outcome)) {
      return responder(res, 400, { code: '22023', details: null, hint: null, message: 'Invalid outcome' });
    }
    if (!ficha || !['pending', 'failed'].includes(ficha.storage_status)) return responder(res, 200, { changed: false });
    ficha.storage_status = corpo.p_outcome;
    if (corpo.p_outcome === 'stored') {
      if (corpo.p_content_type) ficha.content_type = String(corpo.p_content_type).toLowerCase();
      ficha.byte_size = corpo.p_byte_size;
    }
    // É isto que faz as telas abertas perceberem que o arquivo chegou (ou não).
    anotarMudanca(ficha.workspace_id);
    return responder(res, 200, { changed: true, status: ficha.storage_status });
  }

  return responder(res, 404, { code: 'PGRST202', details: null, hint: null, message: `Função não imitada: ${nome}` });
}

/* -------------------------------------------------------------------------- */
/* Depósito de arquivos (Supabase Storage)                                    */
/* -------------------------------------------------------------------------- */

/** O navegador fala direto com o depósito, a partir de outro endereço (o do painel). */
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,HEAD,PUT,POST,DELETE,OPTIONS',
  'access-control-allow-headers': '*',
  'access-control-max-age': '3600',
};
const NOME_DO_DEPOSITO = 'midias';
const LIMITE_DO_DEPOSITO = 25 * MB;

/** As respostas de erro têm o formato do depósito de verdade (sempre HTTP 400, com o código por dentro). */
const erroDoDeposito = (res, codigo, erro, mensagem) => responder(res, 400, { statusCode: String(codigo), error: erro, message: mensagem }, CORS);
const naoEncontradoNoDeposito = (res) => erroDoDeposito(res, 404, 'not_found', 'Object not found');

/** Quem pode ler: o servidor do painel, ou quem participa da empresa (a empresa é a primeira pasta do caminho). */
function podeLerNoDeposito(req, caminho) {
  if (ehOServidorDoPainel(req)) return true;
  const usuario = usuarioDaRequisicao(req);
  return Boolean(usuario && workspacesDoUsuario(usuario).includes(caminho.split('/')[0]));
}

/** Quem pode subir: o servidor do painel; ou a pessoa, na pasta "envios" de uma conversa ou em "campanhas/<pasta>" da empresa. */
function podeSubirNoDeposito(req, caminho) {
  if (ehOServidorDoPainel(req)) return true;
  const usuario = usuarioDaRequisicao(req);
  if (!usuario) return false;
  const [workspaceId, segundo] = caminho.split('/');
  if (!workspacesDoUsuario(usuario).includes(workspaceId)) return false;
  if (CAMINHO_DE_CAMPANHA.test(caminho) || CAMINHO_DE_CATALOGO.test(caminho) || CAMINHO_DE_AUDIO.test(caminho)) return true;
  return Boolean(
    CAMINHO_DE_ENVIO.test(caminho) &&
      tabelas.conversations.some((conversa) => conversa.workspace_id === workspaceId && conversa.id === segundo),
  );
}

function assinar(caminho, uso) {
  const codigo = crypto.randomBytes(18).toString('hex');
  assinaturas.set(codigo, { caminho, uso });
  return codigo;
}

/** Entrega um arquivo, inteiro ou só o pedaço pedido (o tocador de áudio e vídeo do navegador pede pedaços). */
function entregarArquivo(req, res, arquivo, baixarComo) {
  const total = arquivo.dados.length;
  const cabecalhos = {
    ...CORS,
    'content-type': arquivo.conteudo,
    'accept-ranges': 'bytes',
    'cache-control': 'max-age=3600',
    ...(baixarComo ? { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(baixarComo)}` } : {}),
  };
  const faixa = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
  if (faixa && (faixa[1] || faixa[2])) {
    const inicio = faixa[1] ? Number(faixa[1]) : Math.max(total - Number(faixa[2]), 0);
    const fim = faixa[1] && faixa[2] ? Math.min(Number(faixa[2]), total - 1) : total - 1;
    if (inicio > fim || inicio >= total) {
      res.writeHead(416, { ...cabecalhos, 'content-range': `bytes */${total}` });
      return res.end();
    }
    res.writeHead(206, { ...cabecalhos, 'content-range': `bytes ${inicio}-${fim}/${total}`, 'content-length': fim - inicio + 1 });
    return res.end(req.method === 'HEAD' ? undefined : arquivo.dados.subarray(inicio, fim + 1));
  }
  res.writeHead(200, { ...cabecalhos, 'content-length': total });
  return res.end(req.method === 'HEAD' ? undefined : arquivo.dados);
}

async function rotasDoDeposito(req, res, url) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    return res.end();
  }
  const resto = decodeURIComponent(url.pathname.slice('/storage/v1/'.length));
  const depois = (prefixo) => (resto.startsWith(prefixo) ? resto.slice(prefixo.length) : null);
  const codigo = url.searchParams.get('token') ?? '';

  // Pedir um endereço de uso único para subir um arquivo.
  let caminho = depois(`object/upload/sign/${NOME_DO_DEPOSITO}/`);
  if (caminho !== null && req.method === 'POST') {
    if (!podeSubirNoDeposito(req, caminho)) return erroDoDeposito(res, 403, 'Unauthorized', 'new row violates row-level security policy');
    if (deposito.has(caminho)) return erroDoDeposito(res, 409, 'Duplicate', 'The resource already exists');
    const novo = assinar(caminho, 'subir');
    return responder(res, 200, { url: `/object/upload/sign/${NOME_DO_DEPOSITO}/${caminho}?token=${novo}`, token: novo }, CORS);
  }
  // Subir o arquivo nesse endereço (sem login: o que vale é o código do endereço).
  if (caminho !== null && req.method === 'PUT') {
    const { dados, tamanho } = await lerArquivo(req);
    if (subidasQueVaoFalhar > 0) {
      subidasQueVaoFalhar -= 1;
      return responder(res, 500, { statusCode: '500', error: 'Internal', message: 'falha simulada ao subir' }, CORS);
    }
    const assinatura = assinaturas.get(codigo);
    if (!assinatura || assinatura.uso !== 'subir' || assinatura.caminho !== caminho) return erroDoDeposito(res, 400, 'InvalidJWT', 'Invalid JWT');
    if (deposito.has(caminho)) return erroDoDeposito(res, 409, 'Duplicate', 'The resource already exists');
    if (tamanho > LIMITE_DO_DEPOSITO) return erroDoDeposito(res, 413, 'Payload too large', 'The object exceeded the maximum allowed size');
    deposito.set(caminho, { dados, conteudo: String(req.headers['content-type'] ?? 'application/octet-stream') });
    return responder(res, 200, { Key: `${NOME_DO_DEPOSITO}/${caminho}` }, CORS);
  }

  // Pedir um endereço de leitura que vale por pouco tempo.
  caminho = depois(`object/sign/${NOME_DO_DEPOSITO}/`);
  if (caminho !== null && req.method === 'POST') {
    if (!podeLerNoDeposito(req, caminho) || !deposito.has(caminho)) return naoEncontradoNoDeposito(res);
    return responder(res, 200, { signedURL: `/object/sign/${NOME_DO_DEPOSITO}/${caminho}?token=${assinar(caminho, 'ler')}` }, CORS);
  }
  // Ler nesse endereço (sem login).
  if (caminho !== null && (req.method === 'GET' || req.method === 'HEAD')) {
    const assinatura = assinaturas.get(codigo);
    const arquivo = deposito.get(caminho);
    if (!assinatura || assinatura.uso !== 'ler' || assinatura.caminho !== caminho) return erroDoDeposito(res, 400, 'InvalidJWT', 'Invalid JWT');
    if (!arquivo) return naoEncontradoNoDeposito(res);
    return entregarArquivo(req, res, arquivo, url.searchParams.get('download'));
  }

  // Apagar (servidor do painel ou mídia de campanha da própria empresa).
  if (resto === `object/${NOME_DO_DEPOSITO}` && req.method === 'DELETE') {
    const usuario = usuarioDaRequisicao(req);
    const { prefixes: caminhos = [] } = await lerCorpo(req);
    const permitido =
      ehOServidorDoPainel(req) ||
      (usuario &&
        caminhos.every(
          (item) =>
            (CAMINHO_DE_CAMPANHA.test(item) || CAMINHO_DE_CATALOGO.test(item) || CAMINHO_DE_AUDIO.test(item)) &&
            workspacesDoUsuario(usuario).includes(item.split('/')[0]),
        ));
    if (!permitido) return erroDoDeposito(res, 403, 'Unauthorized', 'new row violates row-level security policy');
    const apagados = caminhos.filter((item) => deposito.delete(item));
    return responder(res, 200, apagados.map((item) => ({ name: item, bucket_id: NOME_DO_DEPOSITO })), CORS);
  }

  caminho = depois(`object/${NOME_DO_DEPOSITO}/`);
  // Ler com login (é como o servidor do painel lê o arquivo que vai enviar).
  if (caminho !== null && req.method === 'GET') {
    const arquivo = deposito.get(caminho);
    if (!podeLerNoDeposito(req, caminho) || !arquivo) return naoEncontradoNoDeposito(res);
    return entregarArquivo(req, res, arquivo, null);
  }
  // Guardar com login (é como o servidor do painel guarda o arquivo que buscou na Evolution).
  if (caminho !== null && req.method === 'POST') {
    const { dados, tamanho } = await lerArquivo(req);
    if (!podeSubirNoDeposito(req, caminho)) return erroDoDeposito(res, 403, 'Unauthorized', 'new row violates row-level security policy');
    if (deposito.has(caminho) && req.headers['x-upsert'] !== 'true') return erroDoDeposito(res, 409, 'Duplicate', 'The resource already exists');
    if (tamanho > LIMITE_DO_DEPOSITO) return erroDoDeposito(res, 413, 'Payload too large', 'The object exceeded the maximum allowed size');
    deposito.set(caminho, { dados, conteudo: String(req.headers['content-type'] ?? 'application/octet-stream') });
    return responder(res, 200, { Key: `${NOME_DO_DEPOSITO}/${caminho}`, Id: crypto.randomUUID() }, CORS);
  }

  return responder(res, 404, { message: `Rota do depósito não imitada: ${req.method} ${url.pathname}` }, CORS);
}

/** Só para os testes: põe as conversas da Empresa da Inbox de volta no começo. */
function reiniciarInbox() {
  const inbox = criarInbox();
  // Primeiro o CRM esvazia o que é dele (etiquetas, vínculos, lembretes, automações); só depois as
  // tabelas voltam ao cenário — ao contrário, as etiquetas do cenário seriam apagadas junto.
  crmDoBanco.limparWorkspace(WORKSPACE_INBOX);
  for (const tabela of ['instances', 'contacts', 'conversations', 'messages', 'message_attachments', 'crm_tags']) {
    tabelas[tabela] = [...tabelas[tabela].filter((linha) => linha.workspace_id !== WORKSPACE_INBOX), ...inbox[tabela]];
  }
  for (const caminho of [...deposito.keys()]) if (caminho.startsWith(`${WORKSPACE_INBOX}/`)) deposito.delete(caminho);
  for (const arquivo of inbox.arquivos) deposito.set(arquivo.caminho, { dados: arquivo.dados, conteudo: arquivo.conteudo });
  assinaturas.clear();
  avisosRecebidos.clear();
  subidasQueVaoFalhar = 0;
  pausasDaIa.delete(WORKSPACE_INBOX);
  anotarMudanca(WORKSPACE_INBOX);
}

/** Só para os testes: um cliente escreve numa conversa da Empresa da Inbox (como se o aviso da Evolution tivesse chegado). */
function receberMensagem(conversaId, texto) {
  const conversa = tabelas.conversations.find((item) => item.id === conversaId && item.workspace_id === WORKSPACE_INBOX);
  if (!conversa) return false;
  const agora = new Date().toISOString();
  tabelas.messages.push({
    id: crypto.randomUUID(),
    workspace_id: WORKSPACE_INBOX,
    conversation_id: conversa.id,
    instance_id: conversa.instance_id,
    provider_message_id: `WA-${crypto.randomUUID()}`,
    idempotency_key: null,
    direction: 'inbound',
    source_engine: 'evolution',
    actor_type: 'contact',
    status: 'received',
    body_text: texto,
    occurred_at: agora,
    created_at: agora,
    sent_by: null,
  });
  Object.assign(conversa, {
    last_message_at: agora,
    activity_at: agora,
    last_message_preview: texto.slice(0, 300),
    unread_count: (conversa.unread_count ?? 0) + 1,
    stage: conversa.stage === 'waiting_customer' ? 'human' : conversa.stage,
  });
  anotarMudanca(WORKSPACE_INBOX);
  return true;
}

/** O Motor de IA e o Treinamento (as regras estão em ia-no-banco-falso.mjs). */
const iaDoBanco = criarIaDoBanco({ tabelas, responder });
/** O CRM da Inbox (as regras estão em crm-no-banco-falso.mjs). */
const crmDoBanco = criarCrmDoBanco({ tabelas, participacoes: PARTICIPACOES, responder, anotarMudanca, deposito });
/** A Fase 5: Campanhas, Fila Segura e Segurança (regras em campanhas-seguranca-no-banco-falso.mjs). */
const campanhasSegurancaDoBanco = criarCampanhasESegurancaDoBanco({
  tabelas,
  participacoes: PARTICIPACOES,
  responder,
  deposito,
});
/** A Fase 6: Catálogo, PIX, Áudios Estratégicos e Simulador. */
const recursosSimuladorDoBanco = criarRecursosESimuladorDoBanco({
  participacoes: PARTICIPACOES,
  responder,
  deposito,
});

/**
 * A configuração de transcrição da empresa: a chave da Groq cifrada e se o Gemini pode entrar como reserva.
 * Regras iguais às da tabela de verdade (supabase/migrations/20261119010000_audio_transcription_groq.sql):
 * só o servidor do painel (chave do servidor) enxerga as linhas; a chave nunca vai inteira para a tela.
 */
async function tabelaDeTranscricao(req, res, params) {
 const colunas = ['groq_ciphertext', 'gemini_fallback', 'updated_at'];
 const projeto = (linha) => (linha ? Object.fromEntries(colunas.map((coluna) => [coluna, linha[coluna] ?? null])) : null);
 const linhas = tabelas.workspace_transcription_settings;
 if (req.method === 'POST') {
  const corpo = await lerCorpo(req);
  const itens = Array.isArray(corpo) ? corpo : [corpo];
  for (const item of itens) {
   if (!item || typeof item.workspace_id !== 'string') return responder(res, 400, { code: '23502', details: null, hint: null, message: 'null value in column "workspace_id"' });
   if (item.groq_ciphertext !== null && item.groq_ciphertext !== undefined && !/^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]+$/.test(String(item.groq_ciphertext))) {
    return responder(res, 400, { code: '23514', details: null, hint: null, message: 'new row violates check constraint "transcription_ciphertext"' });
   }
   const existente = linhas.find((linha) => linha.workspace_id === item.workspace_id);
   if (existente) Object.assign(existente, item);
   else linhas.push({ gemini_fallback: false, ...item });
  }
  return responder(res, 201, itens.map((item) => projeto(linhas.find((linha) => linha.workspace_id === item.workspace_id))));
 }
 let encontradas = linhas.filter((linha) => {
  for (const [coluna, expressao] of params) {
   if (['select', 'on_conflict'].includes(coluna)) continue;
   if (!passaNoFiltro(linha, coluna, expressao)) return false;
  }
  return true;
 });
 const querUmObjeto = String(req.headers.accept ?? '').includes('vnd.pgrst.object');
 if (querUmObjeto) {
  return encontradas.length === 1
   ? responder(res, 200, projeto(encontradas[0]))
   : responder(res, 406, { code: 'PGRST116', details: `The result contains ${encontradas.length} rows`, message: 'JSON object requested, multiple (or no) rows returned' });
 }
 return responder(res, 200, encontradas.map(projeto));
}

async function rotasDeDados(req, res, url) {
  const recurso = url.pathname.replace('/rest/v1/', '');

  // O servidor do painel, com a chave do servidor (não há pessoa logada: é o aviso da Evolution chegando).
  if (req.method === 'POST' && recurso.startsWith('rpc/') && FUNCOES_DO_SERVIDOR.includes(recurso.slice(4))) {
    if (!ehOServidorDoPainel(req)) return responder(res, 403, { code: '42501', details: null, hint: null, message: 'permission denied for function' });
    return acoesDoServidor(res, recurso.slice(4), await lerCorpo(req));
  }

  if (req.method === 'POST' && recurso.startsWith('rpc/') && FUNCOES_SERVIDOR_FASE7.includes(recurso.slice(4))) {
    if (!ehOServidorDoPainel(req)) return responder(res, 403, { code: '42501', details: null, hint: null, message: 'permission denied for function' });
    return contasESuporteDoBanco.acoesDoServidor(res, recurso.slice(4), await lerCorpo(req));
  }

  // A configuração de transcrição (Groq + reserva Gemini) é acessada pelo servidor do painel, com a chave
  // do servidor — como a tabela de verdade, que só o service_role enxerga.
  if (recurso === 'workspace_transcription_settings') {
    if (!ehOServidorDoPainel(req)) return responder(res, 403, { code: '42501', details: null, hint: null, message: 'permission denied for table workspace_transcription_settings' });
    return await tabelaDeTranscricao(req, res, url.searchParams);
  }

  const usuario = usuarioDaRequisicao(req);
  if (!usuario) return naoAutorizado(res);
  const permitidos = workspacesDoUsuario(usuario);

  if (req.method === 'POST' && FUNCOES_DA_INBOX.includes(recurso.slice(4)) && recurso.startsWith('rpc/')) {
    return acoesDaInbox(res, usuario, recurso.slice(4), await lerCorpo(req));
  }

  if (req.method === 'POST' && recurso.startsWith('rpc/') && FUNCOES_DO_CRM.includes(recurso.slice(4))) {
    return crmDoBanco.acoesDoCrm(res, usuario, recurso.slice(4), await lerCorpo(req));
  }

  if (req.method === 'POST' && recurso.startsWith('rpc/') && FUNCOES_DA_IA.includes(recurso.slice(4))) {
    return iaDoBanco.acoesDaIa(res, usuario, recurso.slice(4), await lerCorpo(req));
  }

  if (req.method === 'POST' && recurso.startsWith('rpc/') && FUNCOES_SEGURANCA_E_CAMPANHAS.includes(recurso.slice(4))) {
    return campanhasSegurancaDoBanco.acoes(res, usuario, recurso.slice(4), await lerCorpo(req));
  }

  if (req.method === 'POST' && recurso.startsWith('rpc/') && FUNCOES_RECURSOS_E_SIMULADOR.includes(recurso.slice(4))) {
    return recursosSimuladorDoBanco.acoes(res, usuario, recurso.slice(4), await lerCorpo(req));
  }

  if (req.method === 'POST' && recurso.startsWith('rpc/') && FUNCOES_CONTAS_E_SUPORTE.includes(recurso.slice(4))) {
    return contasESuporteDoBanco.acoes(res, usuario, recurso.slice(4), await lerCorpo(req));
  }

  if (req.method === 'POST' && recurso.startsWith('rpc/') && FUNCOES_DO_ATENDENTE.includes(recurso.slice(4))) {
    return acoesDoAtendente(res, usuario, recurso.slice(4), await lerCorpo(req));
  }

  if (req.method === 'POST' && recurso.startsWith('rpc/') && recurso !== 'rpc/is_my_platform_master') {
    const corpo = await lerCorpo(req);
    const fn = recurso.slice(4);
    if (FUNCOES_DO_MOTOR_LOCAL.has(fn)) {
      return acoesDoMotorLocal(res, usuario, fn, corpo);
    }
    return acoesDosChips(res, usuario, fn, corpo);
  }

  if (req.method === 'POST' && recurso === 'rpc/is_my_platform_master') {
    return responder(res, 200, usuario.master === true);
  }

  if (recurso === 'workspace_memberships') {
    if (usuario.bancoFalha) return responder(res, 500, { message: 'falha simulada do banco' });
    const linhas = PARTICIPACOES.filter((p) => p.user_id === usuario.id && p.status === 'active').map((p) => ({
      role: p.role,
      workspaces: WORKSPACES.find((w) => w.id === p.workspace_id) ?? null,
    }));
    return responder(res, 200, linhas);
  }

  if (recurso === 'profiles') {
    if (req.method === 'POST') {
      const salvo = contasESuporteDoBanco.salvarPerfil(usuario, await lerCorpo(req));
      return responder(res, 200, [salvo]);
    }
    const linhas = contasESuporteDoBanco.lerPerfil(usuario);
    const querUmObjeto = String(req.headers.accept ?? '').includes('vnd.pgrst.object');
    if (!querUmObjeto) return responder(res, 200, linhas);
    return linhas.length === 1
      ? responder(res, 200, linhas[0])
      : responder(res, 406, { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' });
  }

  const daFase7 = contasESuporteDoBanco.consultarTabela(recurso, usuario, url.searchParams);
  const tabela = tabelas[recurso];
  if (!daFase7 && !tabela) return responder(res, 404, { message: `Tabela não imitada: ${recurso}` });

  let linhas = daFase7 ?? tabela.filter((linha) => permitidos.includes(linha.workspace_id));
  try {
    for (const [coluna, expressao] of url.searchParams) {
      if (['select', 'order', 'limit', 'offset'].includes(coluna)) continue;
      linhas = linhas.filter((linha) => passaNoFiltro(linha, coluna, expressao));
    }
  } catch (erro) {
    return responder(res, 400, { message: erro.message });
  }

  const limiteParam = Number(url.searchParams.get('limit'));
  if (Number.isInteger(limiteParam) && limiteParam > 0) {
    linhas = linhas.slice(0, limiteParam);
  }

  const faixa = linhas.length === 0 ? `*/${linhas.length}` : `0-${linhas.length - 1}/${linhas.length}`;
  if (req.method === 'HEAD') {
    res.writeHead(200, { 'content-range': faixa, 'content-type': 'application/json; charset=utf-8' });
    return res.end();
  }
  const querUmObjeto = String(req.headers.accept ?? '').includes('vnd.pgrst.object');
  if (querUmObjeto) {
    return linhas.length === 1
      ? responder(res, 200, linhas[0])
      : responder(res, 406, { code: 'PGRST116', details: `The result contains ${linhas.length} rows`, message: 'JSON object requested, multiple (or no) rows returned' });
  }
  return responder(res, 200, linhas, { 'content-range': faixa });
}

const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  try {
    if (url.pathname === '/saude') return responder(res, 200, { ok: true });
    if (url.pathname === '/controle/reiniciar-chips') {
      // Só para os testes: apaga os chips e executores de uma empresa, para cada teste começar do zero.
      const workspace = url.searchParams.get('workspace');
      tabelas.instances = tabelas.instances.filter((chip) => chip.workspace_id !== workspace);
      tabelas.local_executors = tabelas.local_executors.filter((e) => e.workspace_id !== workspace);
      tabelas.local_executor_tokens = tabelas.local_executor_tokens.filter((t) => t.workspace_id !== workspace);
      tabelas.local_motor_commands = tabelas.local_motor_commands.filter((c) => c.workspace_id !== workspace);
      return responder(res, 200, { ok: true });
    }
    if (url.pathname === '/controle/reiniciar-inbox') {
      reiniciarInbox();
      return responder(res, 200, { ok: true });
    }
    if (url.pathname === '/controle/reiniciar-ia') {
      iaDoBanco.reiniciarIa();
      pausasDaIa.clear();
      return responder(res, 200, { ok: true });
    }
    if (url.pathname === '/controle/reiniciar-fase5') {
      campanhasSegurancaDoBanco.reiniciarFase5();
      return responder(res, 200, { ok: true });
    }
    if (url.pathname === '/controle/reiniciar-fase6') {
      recursosSimuladorDoBanco.reiniciarFase6();
      return responder(res, 200, { ok: true });
    }
    if (url.pathname === '/controle/reiniciar-fase7') {
      contasESuporteDoBanco.reiniciarFase7();
      return responder(res, 200, { ok: true });
    }
    if (url.pathname === '/controle/simular-envio-incerto') {
      const ws = url.searchParams.get('workspace') || WORKSPACE_INBOX;
      const alvo = url.searchParams.get('alvo') || 'fila';
      const ok = campanhasSegurancaDoBanco.simularEnvioIncerto(ws, alvo);
      return responder(res, ok ? 200 : 404, { ok });
    }
    if (url.pathname === '/controle/alertas-admin') {
      return responder(res, 200, campanhasSegurancaDoBanco.listarAlertas());
    }
    if (url.pathname === '/controle/ia-na-conversa') {
      // Só para os testes: deixa a IA de uma conversa num estado (como o atendente deixaria).
      // ?conversa=...&estado=respondendo | repassada | sem_leitura | falhou | parada_por_pessoa | limpa
      const conversa = tabelas.conversations.find((item) => item.id === url.searchParams.get('conversa'));
      if (!conversa) return responder(res, 404, { ok: false });
      const estado = url.searchParams.get('estado');
      const daquiAUmaHora = new Date(Date.now() + UMA_HORA_EM_MS).toISOString();
      const limpa = { automation_paused: false, ai_paused_until: null, ai_pause_reason: null, ai_handoff_at: null, ai_handoff_note: null, ai_working: false, assigned_user_id: null };
      const estados = {
        limpa: {},
        respondendo: { stage: 'ai', unread_count: 0 },
        escrevendo: { stage: 'ai', ai_working: true },
        repassada: {
          stage: 'waiting_human',
          unread_count: Math.max(conversa.unread_count ?? 0, 1),
          ai_paused_until: daquiAUmaHora,
          ai_pause_reason: 'handoff',
          ai_handoff_at: new Date().toISOString(),
          ai_handoff_note: url.searchParams.get('recado') ?? 'Cenário: cliente novo | Gatilho: quer fechar o pedido | Próxima jogada: confirmar o endereço',
        },
        sem_leitura: {
          stage: 'waiting_human',
          unread_count: Math.max(conversa.unread_count ?? 0, 1),
          automation_paused: true,
          ai_pause_reason: 'silent_handoff',
          ai_handoff_at: new Date().toISOString(),
          ai_handoff_note: 'O contato mandou um áudio. A IA só escuta áudio pelo Google Gemini, que não está na ordem de uso do Motor de IA (ou está sem chave).',
        },
        falhou: {
          stage: 'waiting_human',
          unread_count: Math.max(conversa.unread_count ?? 0, 1),
          ai_paused_until: daquiAUmaHora,
          ai_pause_reason: 'error',
          ai_handoff_at: new Date().toISOString(),
          ai_handoff_note: 'O Google Gemini recusou a chave. Confira se ela foi copiada inteira e se continua ativa.',
        },
        parada_por_pessoa: { stage: 'waiting_customer', ai_paused_until: daquiAUmaHora, ai_pause_reason: 'human_reply' },
      };
      if (!estados[estado]) return responder(res, 400, { ok: false, erro: 'estado desconhecido' });
      Object.assign(conversa, limpa, estados[estado]);
      anotarMudanca(conversa.workspace_id);
      return responder(res, 200, { ok: true });
    }
    if (url.pathname === '/controle/mensagem-da-ia') {
      // Só para os testes: uma resposta da IA aparece numa conversa (como se o atendente tivesse acabado de enviar).
      const conversa = tabelas.conversations.find((item) => item.id === url.searchParams.get('conversa'));
      if (!conversa) return responder(res, 404, { ok: false });
      const texto = url.searchParams.get('texto') ?? 'Resposta da IA';
      const agora = new Date().toISOString();
      tabelas.messages.push({
        id: crypto.randomUUID(),
        workspace_id: conversa.workspace_id,
        conversation_id: conversa.id,
        instance_id: conversa.instance_id,
        provider_message_id: `WA-IA-${crypto.randomUUID()}`,
        idempotency_key: `ia-${crypto.randomUUID().replaceAll('-', '')}-1`,
        direction: 'outbound',
        source_engine: 'evolution',
        actor_type: 'ai',
        status: url.searchParams.get('situacao') ?? 'sent',
        body_text: texto,
        occurred_at: agora,
        created_at: agora,
        sent_by: null,
      });
      Object.assign(conversa, { last_message_at: agora, activity_at: agora, last_message_preview: texto.slice(0, 300) });
      anotarMudanca(conversa.workspace_id);
      return responder(res, 200, { ok: true });
    }
    if (url.pathname === '/controle/ia-do-chip') {
      // Só para os testes: liga ou desliga a IA de um chip sem passar pela tela.
      const chip = tabelas.instances.find((item) => item.id === url.searchParams.get('chip'));
      if (!chip) return responder(res, 404, { ok: false });
      chip.is_enabled = url.searchParams.get('ligada') === 'sim';
      anotarMudanca(chip.workspace_id);
      return responder(res, 200, { ok: true });
    }
    if (url.pathname === '/controle/receber-mensagem') {
      const ok = receberMensagem(url.searchParams.get('conversa'), url.searchParams.get('texto') ?? 'Mensagem de teste');
      return responder(res, ok ? 200 : 404, { ok });
    }
    if (url.pathname === '/controle/conversas') {
      // Só para os testes: as conversas como estão guardadas (dá para filtrar pela empresa).
      const workspace = url.searchParams.get('workspace');
      return responder(
        res,
        200,
        tabelas.conversations
          .filter((c) => !workspace || c.workspace_id === workspace)
          .map(({ id, workspace_id, stage, is_muted, assigned_user_id, assigned_label, follow_up_at, crm_stage, unread_count }) => ({
            id,
            workspace_id,
            stage,
            is_muted: Boolean(is_muted),
            assigned_user_id: assigned_user_id ?? null,
            assigned_label: assigned_label ?? null,
            follow_up_at: follow_up_at ?? null,
            crm_stage: crm_stage ?? 'novo',
            unread_count: unread_count ?? 0,
          })),
      );
    }
    if (url.pathname === '/controle/seguir-conversa' && req.method === 'POST') {
      // Só para os testes: muda a hora do combinado de retorno e/ou a da última mensagem do cliente.
      const corpo = await lerCorpo(req);
      const conversa = tabelas.conversations.find((c) => c.id === corpo.conversa);
      if (!conversa) return responder(res, 404, { ok: false });
      if ('quando' in corpo) conversa.follow_up_at = corpo.quando;
      if ('ultimaDoCliente' in corpo) conversa.ultima_do_cliente_de_teste = corpo.ultimaDoCliente;
      return responder(res, 200, { ok: true });
    }
    if (url.pathname === '/controle/plantar-mensagem' && req.method === 'POST') {
      // Só para os testes: cria uma mensagem na conversa, com a hora que o teste quiser.
      const corpo = await lerCorpo(req);
      const conversa = tabelas.conversations.find((c) => c.id === corpo.conversa);
      if (!conversa) return responder(res, 404, { ok: false });
      const mensagem = {
        id: crypto.randomUUID(),
        workspace_id: conversa.workspace_id,
        conversation_id: conversa.id,
        direction: corpo.direcao ?? 'inbound',
        actor_type: corpo.direcao === 'outbound' ? 'user' : 'contact',
        status: 'delivered',
        body_text: corpo.texto,
        occurred_at: corpo.quando ?? new Date().toISOString(),
        created_at: corpo.quando ?? new Date().toISOString(),
        sent_by: corpo.direcao === 'outbound' ? (usuarioDaRequisicao(req)?.id ?? null) : null,
        reply_to_message_id: corpo.replyTo ?? null,
      };
      tabelas.messages.push(mensagem);
      conversa.last_message_at = mensagem.occurred_at;
      conversa.last_message_preview = mensagem.body_text;
      conversa.activity_at = mensagem.occurred_at;
      return responder(res, 200, { id: mensagem.id });
    }
    if (url.pathname === '/controle/limpar-conversa' && req.method === 'POST') {
      // Só para os testes: apaga as mensagens de uma conversa.
      const corpo = await lerCorpo(req);
      const antes = tabelas.messages.length;
      tabelas.messages = tabelas.messages.filter((m) => m.conversation_id !== corpo.conversa);
      return responder(res, 200, { apagadas: antes - tabelas.messages.length });
    }
    if (url.pathname === '/controle/automacoes') {
      // Só para os testes: a automação das etapas como está guardada.
      const workspace = url.searchParams.get('workspace');
      return responder(res, 200, tabelas.crm_stage_automations.filter((a) => !workspace || a.workspace_id === workspace));
    }
    if (url.pathname === '/controle/mensagens') {
      // Só para os testes: as mensagens de uma conversa, do jeito que estão guardadas.
      const conversa = url.searchParams.get('conversa');
      return responder(
        res,
        200,
        tabelas.messages
          .filter((mensagem) => mensagem.conversation_id === conversa)
          .map(({ id, body_text, status, direction, provider_message_id, reply_to_message_id }) => {
            const ficha = fichaDoArquivo(id);
            return {
              body_text,
              status,
              direction,
              provider_message_id,
              reply_to_message_id: reply_to_message_id ?? null,
              arquivo: ficha
                ? { tipo: ficha.kind, situacao: ficha.storage_status, nome: ficha.file_name, conteudo: ficha.content_type, tamanho: ficha.byte_size, caminho: ficha.object_key, guardado: deposito.has(ficha.object_key) }
                : null,
            };
          }),
      );
    }
    if (url.pathname === '/controle/falha-ao-subir') {
      // Só para os testes: as próximas N subidas de arquivo falham.
      subidasQueVaoFalhar = Number(url.searchParams.get('vezes') ?? 1);
      return responder(res, 200, { ok: true });
    }
    if (url.pathname === '/controle/arquivos') {
      // Só para os testes: o que está guardado no depósito (dá para filtrar pelo começo do caminho).
      const prefixo = url.searchParams.get('prefixo') ?? '';
      return responder(
        res,
        200,
        [...deposito.entries()].filter(([caminho]) => caminho.startsWith(prefixo)).map(([caminho, arquivo]) => ({ caminho, tamanho: arquivo.dados.length, conteudo: arquivo.conteudo })),
      );
    }
    if (url.pathname.startsWith('/storage/v1/')) return await rotasDoDeposito(req, res, url);
    if (url.pathname.startsWith('/auth/v1/')) return await rotasDeLogin(req, res, url);
    if (url.pathname.startsWith('/rest/v1/')) return await rotasDeDados(req, res, url);
    return responder(res, 404, { message: `Rota não imitada: ${req.method} ${url.pathname}` });
  } catch (erro) {
    console.error('[supabase de mentira] erro:', erro);
    return responder(res, 500, { message: String(erro) });
  }
});

servidor.listen(PORTA, '127.0.0.1', () => {
  console.log(`Supabase de mentira ouvindo em http://127.0.0.1:${PORTA}`);
});
