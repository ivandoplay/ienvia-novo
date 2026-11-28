import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { iniciarPaginaLocal, paginaHtml } from '../src/pagina-local.mjs';
import { lerConfiguracao, salvarConfiguracao } from '../src/config.mjs';

function pastaTemporaria() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ienvia-pagina-seg-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '6.4.4' }));
  return dir;
}

function portaDe(endereco) {
  return Number(new URL(endereco).port);
}

function requisicao(porta, { rota = '/', metodo = 'GET', cabecalhos = {}, corpo = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: porta, path: rota, method: metodo, headers: cabecalhos }, (res) => {
      const partes = [];
      res.on('data', (parte) => partes.push(parte));
      res.on('end', () => resolve({ status: res.statusCode, cabecalhos: res.headers, corpo: Buffer.concat(partes).toString('utf8') }));
    });
    req.on('error', reject);
    if (corpo) req.write(corpo);
    req.end();
  });
}

test('página local recusa Host externo (DNS rebinding) e envia cabeçalhos de segurança', async () => {
  const rootDir = pastaTemporaria();
  const pagina = await iniciarPaginaLocal({
    rootDir,
    porta: 0,
    abrirNavegador: false,
    candidatosDePainel: [],
    lerConfiguracao,
    salvarConfiguracao,
    fetchFn: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    onLog: () => {},
  });
  const porta = portaDe(pagina.endereco);
  try {
    const externo = await requisicao(porta, { cabecalhos: { host: `atacante.exemplo:${porta}` } });
    assert.equal(externo.status, 403);

    const local = await requisicao(porta, { cabecalhos: { host: `127.0.0.1:${porta}` } });
    assert.equal(local.status, 200);
    assert.equal(local.cabecalhos['x-frame-options'], 'DENY');
    assert.equal(local.cabecalhos['x-content-type-options'], 'nosniff');
    assert.match(String(local.cabecalhos['content-security-policy']), /frame-ancestors 'none'/);
  } finally {
    await pagina.fechar();
  }
});

test('ligação recusa painel HTTP fora da própria máquina e não grava credenciais', async () => {
  const rootDir = pastaTemporaria();
  const pagina = await iniciarPaginaLocal({
    rootDir,
    porta: 0,
    abrirNavegador: false,
    candidatosDePainel: [],
    lerConfiguracao,
    salvarConfiguracao,
    fetchFn: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    onLog: () => {},
  });
  try {
    const resp = await fetch(`${pagina.endereco}/api/parear-codigo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ienvia-local': pagina.token },
      body: JSON.stringify({ codigo: 'IENV-ABCD-2345', painel: 'http://painel.exemplo.com' }),
    });
    assert.equal(resp.status, 400);
    const dados = await resp.json();
    assert.match(dados.erro, /inválido/i);
    assert.equal(lerConfiguracao(rootDir).deviceToken, '');
  } finally {
    await pagina.fechar();
  }
});

test('lista de contas não é inserida como HTML bruto (sem XSS no endereço local)', () => {
  const html = paginaHtml({ token: 'x'.repeat(48), estado: { pareado: false, painel: 'https://app.ienvia.online', aparelho: 'PC' } });
  assert.doesNotMatch(html, /\.innerHTML\s*=/);
  assert.match(html, /textContent/);
});
