import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SupervisorDeSessoes } from '../src/sessoes.mjs';

const LIMITE = 25 * 1024 * 1024;

function evento(id) {
  return {
    key: { id, remoteJid: '558681638438@s.whatsapp.net', fromMe: false },
    message: { imageMessage: { mimetype: 'image/jpeg', fileLength: 10 } },
    messageTimestamp: Math.floor(Date.now() / 1000),
  };
}

async function cenario({ buffer, statusMidia = 413, contexto = null }) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ienvia-midia-grande-'));
  const pedidos = [];
  let downloadChamado = 0;
  const supervisor = new SupervisorDeSessoes({
    rootDir,
    panelUrl: 'https://painel.invalido',
    deviceToken: 'token',
    onLog: () => {},
    downloadFactory: async (msg, tipo, opcoes, ctx) => {
      downloadChamado++;
      if (contexto) Object.assign(contexto, ctx);
      return buffer;
    },
    fetchFn: async (url, opcoes) => {
      pedidos.push({ url, opcoes });
      if (url.includes('/api/motor/midia')) return new Response('{}', { status: statusMidia });
      return new Response(JSON.stringify({}), { status: 200 });
    },
  });
  return { rootDir, pedidos, supervisor, downloads: () => downloadChamado };
}

test('mídia acima de 25 MB avisa o painel e libera a fila em vez de retentar para sempre', async () => {
  const { rootDir, pedidos, supervisor, downloads } = await cenario({ buffer: Buffer.alloc(LIMITE + 1, 1) });
  try {
    await supervisor.enviarMidiaRecebida('mensagem-1', evento('x'), { mime: 'image/jpeg', size: LIMITE + 1 });
    assert.equal(downloads(), 0, 'o arquivo nem foi baixado');
    const envio = pedidos.find((p) => p.url.includes('/api/motor/midia'));
    assert.ok(envio);
    assert.equal(envio.opcoes.method, 'POST');
    assert.equal(envio.opcoes.headers['x-ienvia-media-too-large'], String(LIMITE + 1));
    assert.equal(envio.opcoes.body, undefined);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('413 no upload normal é definitivo e não vira nova tentativa', async () => {
  const { rootDir, supervisor } = await cenario({ buffer: Buffer.from('conteudo'), statusMidia: 413 });
  try {
    await assert.doesNotReject(() => supervisor.enviarMidiaRecebida('mensagem-2', evento('y'), { mime: 'image/jpeg' }));
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('download de mídia recebe reuploadRequest do socket, como recomenda a documentação', async () => {
  const contexto = {};
  const { rootDir, supervisor } = await cenario({ buffer: Buffer.from('audio'), statusMidia: 200, contexto });
  try {
    const updateMediaMessage = async () => {};
    await supervisor.enviarMidiaRecebida('mensagem-3', evento('z'), { mime: 'audio/ogg' }, { updateMediaMessage });
    assert.equal(contexto.reuploadRequest, updateMediaMessage);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
