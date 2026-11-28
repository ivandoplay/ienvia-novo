import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SupervisorDeSessoes } from '../src/sessoes.mjs';

const espera = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('falha ao salvar credenciais não gera rejeição não tratada e a sincronização é marcada', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ienvia-eventos-sessao-'));
  const logs = [];
  const sockets = [];
  const supervisor = new SupervisorDeSessoes({
    rootDir,
    panelUrl: 'https://painel.invalido',
    deviceToken: 'token',
    onLog: (texto) => logs.push(texto),
    authFactory: async () => ({ state: { creds: { registered: false } }, saveCreds: async () => { throw new Error('disco cheio'); } }),
    versionFactory: async () => ({ version: [2, 3000, 1] }),
    socketFactory: () => {
      const sock = { ev: new EventEmitter(), ws: new EventEmitter(), end() {}, user: { id: '558681638438:1@s.whatsapp.net' } };
      sockets.push(sock);
      return sock;
    },
    fetchFn: async () => new Response('{}', { status: 200 }),
  });
  try {
    await supervisor.iniciarConexao('inst', { mode: 'qr' });
    const sock = sockets[0];
    sock.ev.emit('creds.update', {});
    await espera(20);
    assert.ok(logs.some((l) => l.includes('Credenciais não salvas')));

    assert.equal(supervisor.sincronizacoes.has('inst'), false);
    sock.ev.emit('connection.update', { receivedPendingNotifications: true });
    assert.equal(supervisor.sincronizacoes.has('inst'), true);

    supervisor.sincronizacoes.delete('inst');
    sock.ev.emit('messaging-history.set', { messages: [], contacts: [], chats: [], isLatest: true });
    assert.equal(supervisor.sincronizacoes.has('inst'), true);
  } finally {
    await supervisor.encerrarTudo();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
