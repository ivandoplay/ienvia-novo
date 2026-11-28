/**
 * Página inicial do Motor local.
 *
 * Substitui o "só terminal": quando a pessoa roda o motor, esta página abre no navegador
 * (http://127.0.0.1:PORTA) e ela escolhe como ligar o aparelho:
 *   1) e-mail (ou usuário) + senha da conta Ienvia  → POST /api/motor/parear-senha
 *   2) código de pareamento IENV-XXXX-XXXX          → POST /api/motor/parear
 *
 * Regra do produto: aqui só se liga o APARELHO ao sistema. Conectar chip/WhatsApp (QR ou código
 * de 8 dígitos) acontece exclusivamente no painel. Esta página não mostra QR nem pede senha do WhatsApp.
 *
 * Segurança: escuta apenas em 127.0.0.1 e exige o token local em cabeçalho — assim outra página
 * aberta no mesmo computador não consegue reinventar o aparelho sem conhecer o token.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const CORPO_MAXIMO = 32 * 1024;
const CABECALHOS_SEGURANCA = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function hostPermitido(host, porta) {
  const valor = String(host || '').toLowerCase();
  return valor === `127.0.0.1:${porta}` || valor === `localhost:${porta}`;
}

function tokenConfere(recebido, esperado) {
  const a = Buffer.from(String(recebido || ''));
  const b = Buffer.from(String(esperado || ''));
  return a.length === b.length && b.length > 0 && crypto.timingSafeEqual(a, b);
}

/** Aceita HTTPS em qualquer painel; HTTP só para desenvolvimento na própria máquina. */
function painelSeguro(valor) {
  const bruto = String(valor ?? '').trim().replace(/\/+$/, '');
  let url;
  try { url = new URL(bruto); } catch { return null; }
  if (url.username || url.password) return null;
  if (url.protocol === 'https:') return bruto;
  if (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname)) return bruto;
  return null;
}

export function lerTokenLocal(rootDir) {
  const arquivo = path.join(rootDir, 'data', 'local-web.json');
  try {
    const salvo = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
    if (typeof salvo?.token === 'string' && salvo.token.length >= 32) return { token: salvo.token, arquivo };
  } catch {
    /* primeiro uso */
  }
  const token = crypto.randomBytes(24).toString('hex');
  fs.mkdirSync(path.dirname(arquivo), { recursive: true, mode: 0o700 });
  fs.writeFileSync(arquivo, JSON.stringify({ token }, null, 2) + '\n', { mode: 0o600 });
  return { token, arquivo };
}

function responderJson(res, status, dados) {
  const corpo = JSON.stringify(dados);
  res.writeHead(status, {
    ...CABECALHOS_SEGURANCA,
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(corpo),
    'cache-control': 'no-store',
  });
  res.end(corpo);
}

function lerCorpo(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const partes = [];
    req.on('data', (parte) => {
      total += parte.length;
      if (total > CORPO_MAXIMO) {
        reject(new Error('Corpo grande demais.'));
        req.destroy();
        return;
      }
      partes.push(parte);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(partes).toString('utf8') || '{}'));
      } catch {
        reject(new Error('JSON inválido.'));
      }
    });
    req.on('error', reject);
  });
}

/** Busca o endereço do painel tentando os domínios oficiais, para a pessoa não digitar nada. */
async function descobrirPainel(fetchFn, candidatos) {
  for (const base of candidatos) {
    try {
      const resp = await fetchFn(`${base}/api/motor/versao`, { signal: AbortSignal.timeout(6000) });
      if (resp.ok) {
        const dados = await resp.json().catch(() => ({}));
        if (dados && typeof dados === 'object' && !('erro' in dados)) return base;
      }
    } catch {
      /* tenta o próximo */
    }
  }
  return null;
}

export async function iniciarPaginaLocal({
  rootDir,
  porta = Number(process.env.IENVIA_MOTOR_PORTA || 4599),
  host = '127.0.0.1',
  abrirNavegador = true,
  candidatosDePainel = ['https://app.ienvia.online', 'https://ienvia.online'],
  lerConfiguracao,
  salvarConfiguracao,
  aoParear,
  fetchFn = fetch,
  onLog = console.log,
}) {
  const { token } = lerTokenLocal(rootDir);
  let portaReal = porta;
  const config = lerConfiguracao(rootDir);
  const estado = {
    painel: config.panelUrl || null,
    pareado: Boolean(config.panelUrl && config.deviceToken),
    aparelho: config.displayName || os.hostname(),
    executorId: config.executorId || null,
    versao: lerVersao(rootDir),
    erro: null,
    ocupado: false,
  };

  const servidor = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${host}:${portaReal}`);

    // Só o endereço local aberto por este motor pode servir a página que contém o token.
    // Sem esta checagem, um domínio externo que resolva para 127.0.0.1 (DNS rebinding)
    // conseguiria ler a página e agir como se fosse o dono do computador.
    if (!hostPermitido(req.headers.host, portaReal)) {
      responderJson(res, 403, { erro: 'Endereço local inválido. Abra pelo endereço mostrado no terminal.' });
      return;
    }

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = paginaHtml({ token, estado });
      res.writeHead(200, { ...CABECALHOS_SEGURANCA, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/estado') {
      responderJson(res, 200, {
        pareado: estado.pareado,
        painel: estado.painel,
        aparelho: estado.aparelho,
        executorId: estado.executorId,
        ocupado: estado.ocupado,
        erro: estado.erro,
      });
      return;
    }

    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      if (!tokenConfere(req.headers['x-ienvia-local'], token)) {
        responderJson(res, 403, { erro: 'Requisição não autorizada. Abra a página pelo endereço mostrado no terminal.' });
        return;
      }
      let corpo;
      try {
        corpo = await lerCorpo(req);
      } catch (err) {
        responderJson(res, 400, { erro: err.message });
        return;
      }
      if (estado.ocupado) {
        responderJson(res, 409, { erro: 'Já existe um pareamento em andamento. Aguarde alguns segundos.' });
        return;
      }

      estado.ocupado = true;
      estado.erro = null;
      try {
        if (url.pathname === '/api/parear-senha') {
          const resultado = await parearComSenha({ rootDir, corpo, estado, fetchFn, lerConfiguracao, salvarConfiguracao });
          responderJson(res, resultado.status, resultado.dados);
        } else if (url.pathname === '/api/parear-codigo') {
          const resultado = await parearComCodigo({ rootDir, corpo, estado, fetchFn, lerConfiguracao, salvarConfiguracao });
          responderJson(res, resultado.status, resultado.dados);
        } else if (url.pathname === '/api/recomecar') {
          estado.pareado = false;
          estado.erro = null;
          responderJson(res, 200, { ok: true });
        } else {
          responderJson(res, 404, { erro: 'Rota não encontrada.' });
        }
      } catch (err) {
        estado.erro = err.message;
        responderJson(res, 500, { erro: err.message });
      } finally {
        estado.ocupado = false;
      }
      if (estado.pareado && typeof aoParear === 'function') {
        try {
          aoParear({ painel: estado.painel, aparelho: estado.aparelho });
        } catch {
          /* o loop principal reclama se não conseguir */
        }
      }
      return;
    }

    responderJson(res, 404, { erro: 'Rota não encontrada.' });
  });

  await new Promise((resolve, reject) => {
    servidor.once('error', reject);
    servidor.listen(porta, host, () => {
      portaReal = servidor.address().port;
      resolve();
    });
  });
  const endereco = `http://${host}:${portaReal}`;

  if (!estado.pareado && abrirNavegador) {
    const painel = await descobrirPainel(fetchFn, candidatosDePainel);
    if (painel) estado.painel = painel;
    abrirNoNavegador(endereco, onLog);
  }

  onLog(`[motor] Página do motor: ${endereco}`);
  if (estado.pareado) onLog(`[motor] Aparelho "${estado.aparelho}" já pareado com ${estado.painel}.`);
  else onLog('[motor] Abra a página acima e ligue o aparelho (senha da conta ou código).');

  return {
    endereco,
    token,
    estado,
    credenciais: { token, estado },
    fechar: () => new Promise((r) => servidor.close(r)),
  };
}

async function parearComCodigo({ rootDir, corpo, estado, fetchFn, lerConfiguracao, salvarConfiguracao }) {
  const codigo = String(corpo.codigo ?? '').trim();
  const painel = painelSeguro(corpo.painel ?? estado.painel ?? '');
  if (!painel) {
    return { status: 400, dados: { erro: 'Endereço do painel inválido. Use o endereço HTTPS oficial do Ienvia.' } };
  }
  if (!codigo) return { status: 400, dados: { erro: 'Digite o código de pareamento.' } };

  const resp = await fetchFn(`${painel}/api/motor/parear`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      code: codigo,
      platform: detectarPlataforma(),
      version: lerVersao(rootDir),
      metadata: { hostname: os.hostname(), arch: process.arch, node: process.version, os_release: os.release() },
    }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);

  if (!resp) return { status: 502, dados: { erro: 'Não consegui falar com o painel. Confira sua internet.' } };
  if (resp.status === 404) {
    return {
      status: 404,
      dados: { erro: `O painel ${painel} está desatualizado e não tem a ligação de aparelho. Fale com o suporte.` },
    };
  }
  const dados = await resp.json().catch(() => ({}));
  if (!resp.ok || !dados.device_token) {
    return { status: resp.status || 400, dados: { erro: dados.erro || 'Código inválido ou expirado. Gere outro no painel.' } };
  }

  salvarConfiguracao(rootDir, {
    panelUrl: painel,
    deviceToken: dados.device_token,
    executorId: dados.executor_id,
    workspaceId: dados.workspace_id,
    displayName: dados.display_name,
  });
  Object.assign(estado, { pareado: true, painel, aparelho: dados.display_name, executorId: dados.executor_id, erro: null });
  const atual = lerConfiguracao(rootDir);
  return { status: 200, dados: { ok: true, aparelho: atual.displayName, painel } };
}

async function parearComSenha({ rootDir, corpo, estado, fetchFn, lerConfiguracao, salvarConfiguracao }) {
  const painel = painelSeguro(corpo.painel ?? estado.painel ?? '');
  if (!painel) {
    return { status: 400, dados: { erro: 'Endereço do painel inválido. Use https://app.ienvia.online' } };
  }

  const resp = await fetchFn(`${painel}/api/motor/parear-senha`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: String(corpo.email ?? '').trim(),
      senha: String(corpo.senha ?? ''),
      workspaceId: corpo.workspaceId ? String(corpo.workspaceId) : undefined,
      aparelho: String(corpo.aparelho ?? os.hostname()).slice(0, 80),
    }),
    signal: AbortSignal.timeout(25_000),
  }).catch(() => null);

  if (!resp) return { status: 502, dados: { erro: 'Não consegui falar com o painel. Confira sua internet.' } };
  if (resp.status === 404) {
    return {
      status: 404,
      dados: { erro: `O painel ${painel} ainda não tem a entrada por senha. Use o código de pareamento ou atualize o painel.` },
    };
  }
  const dados = await resp.json().catch(() => ({}));

  // A conta administra mais de uma empresa: devolve a lista para a página mostrar o seletor.
  if (dados.precisaEscolherConta) {
    return { status: 200, dados: { precisaEscolherConta: true, contas: dados.contas ?? [] } };
  }
  if (!resp.ok || !dados.device_token) {
    return { status: resp.status || 400, dados: { erro: dados.erro || 'Não foi possível ligar o aparelho.' } };
  }

  salvarConfiguracao(rootDir, {
    panelUrl: painel,
    deviceToken: dados.device_token,
    executorId: dados.executor_id,
    workspaceId: dados.workspace_id,
    displayName: dados.display_name,
  });
  Object.assign(estado, { pareado: true, painel, aparelho: dados.display_name, executorId: dados.executor_id, erro: null });
  const atual = lerConfiguracao(rootDir);
  return { status: 200, dados: { ok: true, aparelho: atual.displayName, painel } };
}

function detectarPlataforma() {
  if (process.env.TERMUX_VERSION || String(process.env.PREFIX || '').includes('com.termux')) return 'android-termux';
  return process.platform;
}

function lerVersao(rootDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version || '6.0.0';
  } catch {
    return '6.0.0';
  }
}

function abrirNoNavegador(endereco, onLog) {
  const comando =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', endereco]]
      : process.platform === 'darwin'
        ? ['open', [endereco]]
        : ['xdg-open', [endereco]];
  try {
    const filho = spawn(comando[0], comando[1], { stdio: 'ignore', detached: true });
    filho.on('error', () => onLog(`[motor] Abra no navegador: ${endereco}`));
    filho.unref();
  } catch {
    onLog(`[motor] Abra no navegador: ${endereco}`);
  }
}

export function paginaHtml({ token, estado }) {
  const painel = estado.painel || 'https://app.ienvia.online';
  const pareado = estado.pareado === true;
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  return `<!doctype html>
<html lang="pt-BR"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ienvia Motor</title>
<style>
:root{--bg:#060a09;--card:#0d1413;--card2:#0a1110;--linha:#1d2b28;--texto:#eaf4f1;--fraco:#8aa39c;--mint:#37e0b0;--mint2:#1fb98f;--erro:#ff6b6b}
*{box-sizing:border-box}
html,body{min-height:100%}
body{margin:0;background:radial-gradient(900px 480px at 50% -10%,rgba(55,224,176,.14),transparent 60%),linear-gradient(rgba(255,255,255,.025) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.025) 1px,transparent 1px),var(--bg);
background-size:auto,32px 32px,32px 32px,auto;color:var(--texto);font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;
display:flex;align-items:center;justify-content:center;padding:28px 18px}
.caixa{width:100%;max-width:560px;background:linear-gradient(180deg,rgba(18,28,26,.97),rgba(10,16,15,.99));border:1px solid var(--linha);border-radius:24px;padding:30px;
box-shadow:0 30px 80px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.03);position:relative;overflow:hidden}
.caixa:before{content:"";position:absolute;inset:0 0 auto 0;height:2px;background:linear-gradient(90deg,transparent,var(--mint),transparent);opacity:.65}
.marca{display:flex;align-items:center;gap:12px;font-weight:700;letter-spacing:.01em;font-size:15px}
.logo{width:38px;height:38px;border-radius:12px;background:linear-gradient(145deg,rgba(55,224,176,.22),rgba(55,224,176,.06));border:1px solid rgba(55,224,176,.35);display:grid;place-items:center;color:var(--mint);font-size:20px;font-weight:800}
.versao{color:var(--fraco);font-weight:500;font-size:12px;border-left:1px solid var(--linha);padding-left:10px}
.selo{margin-left:auto;display:inline-flex;align-items:center;gap:7px;font-size:12px;color:var(--fraco);border:1px solid var(--linha);padding:6px 11px;border-radius:999px;background:var(--card2);white-space:nowrap}
.selo:before{content:"";width:7px;height:7px;border-radius:50%;background:var(--fraco);box-shadow:0 0 0 3px rgba(138,163,156,.12)}
.selo.on{color:var(--mint);border-color:rgba(55,224,176,.4)}
.selo.on:before{background:var(--mint);box-shadow:0 0 0 3px rgba(55,224,176,.16)}
h1{font-size:clamp(21px,4vw,26px);line-height:1.2;margin:22px 0 8px;letter-spacing:-.01em}
p.sub{margin:0 0 22px;color:var(--fraco);font-size:14px;line-height:1.6;max-width:44ch}
.abas{display:flex;gap:6px;background:var(--card2);border:1px solid var(--linha);border-radius:14px;padding:5px;margin-bottom:20px}
.abas button{flex:1;display:flex;align-items:center;justify-content:center;gap:7px;background:transparent;border:0;color:var(--fraco);padding:10px 8px;border-radius:10px;font:inherit;font-size:13.5px;cursor:pointer;transition:.18s}
.abas button.ativa{background:#15211e;color:var(--texto);box-shadow:0 1px 0 rgba(255,255,255,.04) inset}
.abas button:hover{color:var(--texto)}
.abas svg{width:15px;height:15px;opacity:.85}
label{display:block;font-size:12.5px;color:var(--fraco);margin:15px 0 7px;font-weight:600;letter-spacing:.01em}
.campo{position:relative}
.campo>svg{position:absolute;left:13px;top:50%;transform:translateY(-50%);width:17px;height:17px;color:var(--fraco);pointer-events:none}
input,select{width:100%;background:#0a1110;border:1px solid var(--linha);border-radius:12px;padding:13px 80px 13px 40px;color:var(--texto);font:inherit;font-size:15px;transition:.18s}
#conta{padding-right:14px}
input::placeholder{color:#5f7a73}
input:focus,select:focus{outline:none;border-color:rgba(55,224,176,.6);box-shadow:0 0 0 4px rgba(55,224,176,.1);background:#0b1413}
.olho{position:absolute;right:8px;top:50%;transform:translateY(-50%);background:transparent;border:0;color:var(--fraco);font-size:12px;font-weight:600;cursor:pointer;padding:7px 9px;border-radius:8px}
.olho:hover{color:var(--mint);background:rgba(55,224,176,.07)}
button.principal{position:relative;width:100%;margin-top:22px;background:linear-gradient(180deg,var(--mint),var(--mint2));color:#032019;border:0;border-radius:12px;padding:14px 16px;font:inherit;font-weight:800;font-size:15px;letter-spacing:.01em;cursor:pointer;transition:.18s;overflow:hidden}
button.principal:hover:not(:disabled){filter:brightness(1.06);transform:translateY(-1px)}
button.principal:active:not(:disabled){transform:translateY(0)}
button.principal:disabled{opacity:.55;cursor:default}
button.principal.carregando{color:transparent}
button.principal.carregando:after{content:"";position:absolute;left:50%;top:50%;width:18px;height:18px;margin:-9px 0 0 -9px;border:2px solid rgba(3,32,25,.35);border-top-color:#032019;border-radius:50%;animation:girar .7s linear infinite}
@keyframes girar{to{transform:rotate(360deg)}}
button.secundario{width:100%;margin-top:22px;background:transparent;color:var(--texto);border:1px solid var(--linha);border-radius:12px;padding:13px;font:inherit;font-weight:600;font-size:14px;cursor:pointer;transition:.18s}
button.secundario:hover{border-color:#2c403b;background:rgba(255,255,255,.02)}
.recado{display:flex;gap:9px;align-items:flex-start;margin-top:16px;padding:12px 14px;border-radius:12px;font-size:13.5px;line-height:1.5}
.recado:before{content:"!";flex:0 0 auto;width:18px;height:18px;border-radius:50%;display:grid;place-items:center;font-size:11px;font-weight:800}
.recado.erro{background:rgba(255,107,107,.09);border:1px solid rgba(255,107,107,.32);color:#ffc0c0}
.recado.erro:before{background:rgba(255,107,107,.2);color:#ff9d9d}
.recado.ok{background:rgba(55,224,176,.09);border:1px solid rgba(55,224,176,.3);color:#b9f7e6}
.recado.ok:before{content:"✓";background:rgba(55,224,176,.18);color:var(--mint)}
.nota{margin:20px 0 0;font-size:12.5px;color:var(--fraco);line-height:1.6;border-top:1px solid var(--linha);padding-top:15px;display:flex;gap:8px}
.nota svg{flex:0 0 auto;width:15px;height:15px;margin-top:1px;opacity:.8}
.dado{display:flex;justify-content:space-between;gap:16px;font-size:13.5px;padding:11px 0;border-bottom:1px dashed var(--linha)}
.dado span:first-child{color:var(--fraco)}
.dado span:last-child{text-align:right;word-break:break-word}
.sucesso{display:grid;place-items:center;padding:10px 0 8px}
.sucesso .anel{width:64px;height:64px;border-radius:50%;background:rgba(55,224,176,.1);border:1px solid rgba(55,224,176,.35);display:grid;place-items:center;color:var(--mint);font-size:28px;animation:aparecer .35s ease-out}
@keyframes aparecer{from{transform:scale(.8);opacity:0}to{transform:scale(1);opacity:1}}
[hidden]{display:none!important}
@media(max-width:480px){body{padding:14px 10px}.caixa{padding:22px 18px;border-radius:20px}.versao{display:none}input,select{padding-right:54px}}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style></head>
<body><main class="caixa">
  <header class="marca">
    <div class="logo" aria-hidden="true">∞</div>
    <div>Ienvia Motor</div>
    <span class="versao">v${esc(estado.versao || '6.0.0')}</span>
    <span class="selo ${pareado ? 'on' : ''}" id="selo">${pareado ? 'ligado' : 'não ligado'}</span>
  </header>
  <h1 id="titulo">${pareado ? 'Este aparelho já está ligado' : 'Ligue este aparelho à sua conta'}</h1>
  <p class="sub" id="subtitulo">${pareado
    ? 'Está tudo certo: o motor está rodando e recebendo comandos do painel. Para conectar um WhatsApp, use o painel em Conexões / Instâncias.'
    : 'Entre com a mesma conta que você usa no painel. Depois de ligar, os WhatsApps são conectados no painel — aqui não se conecta chip.'}</p>

  <section id="blocoPareado" ${pareado ? '' : 'hidden'}>
    <div class="sucesso" aria-hidden="true"><div class="anel">✓</div></div>
    <div class="dado"><span>Aparelho</span><span id="dAparelho">${esc(estado.aparelho)}</span></div>
    <div class="dado"><span>Painel</span><span id="dPainel">${esc(painel)}</span></div>
    <div class="dado"><span>Situação</span><span id="dSituacao">recebendo comandos</span></div>
    <button class="secundario" id="bRecomecar">Ligar outro aparelho</button>
  </section>

  <section id="blocoLigar" ${pareado ? 'hidden' : ''}>
    <div class="abas" role="tablist" aria-label="Forma de ligar o aparelho">
      <button data-aba="senha" class="ativa" id="abaSenha" role="tab" aria-selected="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7 8 6 8-6"/></svg>
        E-mail e senha
      </button>
      <button data-aba="codigo" id="abaCodigo" role="tab" aria-selected="false">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l2 2M14 9l2 2"/></svg>
        Código de pareamento
      </button>
    </div>

    <div id="painelSenha" role="tabpanel">
      <label for="email">E-mail ou usuário da conta</label>
      <div class="campo">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/></svg>
        <input id="email" type="text" autocomplete="username" inputmode="email" placeholder="voce@empresa.com">
      </div>
      <label for="senha">Senha</label>
      <div class="campo">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
        <input id="senha" type="password" autocomplete="current-password" placeholder="sua senha do painel">
        <button type="button" class="olho" id="verSenha" aria-label="Mostrar senha">Mostrar</button>
      </div>
      <label for="conta" id="rotuloConta" hidden>Qual conta?</label>
      <select id="conta" hidden></select>
      <button class="principal" id="bSenha">Ligar este aparelho</button>
    </div>

    <div id="painelCodigo" hidden role="tabpanel">
      <label for="codigo">Código gerado no painel</label>
      <div class="campo">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l2 2M14 9l2 2"/></svg>
        <input id="codigo" type="text" placeholder="IENV-XXXX-XXXX" autocapitalize="characters" spellcheck="false" autocomplete="one-time-code">
      </div>
      <button class="principal" id="bCodigo">Ligar com código</button>
      <p class="nota"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.5"/></svg><span>O código é criado em <strong>Conexões / Motor</strong>, no painel, e vale 15 minutos.</span></p>
    </div>
  </section>

  <div id="recado" class="recado erro" role="status" aria-live="polite" hidden></div>

  <p class="nota"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg><span>A senha serve só para ligar o aparelho agora — o motor não guarda senha, guarda um token próprio.
  Conectar WhatsApp (QR ou código de 8 dígitos) é feito exclusivamente no painel do Ienvia.</span></p>
</main>
<script>
const TOKEN = ${JSON.stringify(token)};
const PAINEL = ${JSON.stringify(painel)};
const q = (s) => document.querySelector(s);
function recado(texto, tipo){
  const el = q('#recado');
  el.hidden = !texto; el.className = 'recado ' + (tipo || 'erro'); el.textContent = texto || '';
}
function trocarAba(qual){
  const senha = qual === 'senha';
  q('#abaSenha').classList.toggle('ativa', senha);
  q('#abaCodigo').classList.toggle('ativa', !senha);
  q('#abaSenha').setAttribute('aria-selected', senha ? 'true' : 'false');
  q('#abaCodigo').setAttribute('aria-selected', senha ? 'false' : 'true');
  q('#painelSenha').hidden = !senha;
  q('#painelCodigo').hidden = senha;
  recado('');
  (senha ? q('#email') : q('#codigo')).focus();
}
q('#abaSenha').onclick = () => trocarAba('senha');
q('#abaCodigo').onclick = () => trocarAba('codigo');
q('#verSenha').onclick = () => {
  const campo = q('#senha');
  const visivel = campo.type === 'text';
  campo.type = visivel ? 'password' : 'text';
  q('#verSenha').textContent = visivel ? 'Mostrar' : 'Ocultar';
  q('#verSenha').setAttribute('aria-label', visivel ? 'Mostrar senha' : 'Ocultar senha');
};
function carregar(botao, ativo){
  botao.disabled = ativo;
  botao.classList.toggle('carregando', ativo);
  botao.setAttribute('aria-busy', ativo ? 'true' : 'false');
}
async function enviar(rota, corpo, botao){
  carregar(botao, true);
  recado('');
  try {
    const resp = await fetch(rota, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ienvia-local': TOKEN },
      body: JSON.stringify(corpo),
    });
    return await resp.json();
  } catch (e) {
    return { erro: 'Não consegui falar com o motor. Ele ainda está rodando?' };
  } finally {
    carregar(botao, false);
  }
}
q('#bSenha').onclick = async () => {
  const botao = q('#bSenha');
  const email = q('#email').value.trim();
  const senha = q('#senha').value;
  if (!email || !senha) { recado('Digite o e-mail (ou usuário) e a senha.'); return; }
  const dados = await enviar('/api/parear-senha', { email, senha, painel: PAINEL, workspaceId: q('#conta').value || undefined, aparelho: ${JSON.stringify(os.hostname())} }, botao);
  if (dados.precisaEscolherConta) {
    const sel = q('#conta');
    const contas = Array.isArray(dados.contas) ? dados.contas : [];
    sel.replaceChildren(...contas.map(c => {
      const opcao = document.createElement('option');
      opcao.value = String(c?.id ?? '');
      opcao.textContent = String(c?.name ?? '');
      return opcao;
    }));
    sel.hidden = false; q('#rotuloConta').hidden = false;
    recado('Sua conta administra mais de uma empresa. Escolha qual usar e clique de novo.', 'ok');
    sel.focus();
    return;
  }
  if (dados.ok) { ligado(dados); return; }
  recado(dados.erro || 'Não foi possível ligar o aparelho.');
  q('#senha').value = '';
};
q('#bCodigo').onclick = async () => {
  const botao = q('#bCodigo');
  const codigo = q('#codigo').value.trim().toUpperCase();
  if (!codigo) { recado('Digite o código de pareamento.'); return; }
  const dados = await enviar('/api/parear-codigo', { codigo, painel: PAINEL }, botao);
  if (dados.ok) { ligado(dados); return; }
  recado(dados.erro || 'Código inválido ou expirado.');
};
q('#bRecomecar').onclick = async () => {
  await fetch('/api/recomecar', { method: 'POST', headers: { 'x-ienvia-local': TOKEN } }).catch(() => null);
  q('#blocoPareado').hidden = true; q('#blocoLigar').hidden = false;
  q('#titulo').textContent = 'Ligue este aparelho à sua conta';
  q('#subtitulo').textContent = 'Entre com a mesma conta que você usa no painel. Depois de ligar, os WhatsApps são conectados no painel — aqui não se conecta chip.';
  q('#selo').textContent = 'não ligado'; q('#selo').classList.remove('on');
  q('#dAparelho').textContent = ''; q('#dPainel').textContent = '';
  recado('');
  q('#email').focus();
};
function ligado(dados){
  q('#dAparelho').textContent = dados.aparelho || '';
  q('#dPainel').textContent = dados.painel || PAINEL;
  q('#blocoLigar').hidden = true; q('#blocoPareado').hidden = false;
  q('#titulo').textContent = 'Aparelho ligado!';
  q('#selo').textContent = 'ligado'; q('#selo').classList.add('on');
  q('#subtitulo').textContent = 'O motor já está recebendo comandos. Conecte seus WhatsApps no painel.';
  recado('Tudo certo. Você já pode fechar esta aba — mas deixe o motor aberto no computador.', 'ok');
}
for (const id of ['email', 'senha']) q('#' + id).addEventListener('keydown', (e) => { if (e.key === 'Enter') q('#bSenha').click(); });
q('#codigo').addEventListener('keydown', (e) => { if (e.key === 'Enter') q('#bCodigo').click(); });
</script></body></html>`;
}
