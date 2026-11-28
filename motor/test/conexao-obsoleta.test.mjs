import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SupervisorDeSessoes } from '../src/sessoes.mjs';

const espera = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function criarSupervisor(rootDir) {
  const sockets = [];
  const supervisor = new SupervisorDeSessoes({
    rootDir,
    panelUrl: 'https://painel.invalido',
    deviceToken: 'token',
    onLog: () => {},
    connectTimeoutMs: 150,
    authFactory: async () => ({ state: { creds: { registered: false } }, saveCreds: async () => {} }),
    versionFactory: async () => ({ version: [2, 3000, 1] }),
    socketFactory: () => {
      const sock = { ev: new EventEmitter(), ws: new EventEmitter(), end() {}, requestPairingCode: async () => 'ABCD1234' };
      sockets.push(sock);
      return sock;
    },
    fetchFn: async () => new Response('{}', { status: 200 }),
  });
  return { supervisor, sockets };
}

test('comando de conexão antigo que expira não derruba a sessão iniciada depois', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ienvia-conexao-obsoleta-'));
  const { supervisor, sockets } = criarSupervisor(rootDir);
  try {
    const antigo = supervisor.executarComando({ id: 'cmd-antigo', instance_id: 'inst', command_type: 'connect_qr' });
    await espera(30);
    assert.equal(sockets.length, 1, 'primeiro comando abriu o primeiro socket');

    const novo = supervisor.executarComando({ id: 'cmd-novo', instance_id: 'inst', command_type: 'connect_qr' });
    await espera(30);
    assert.equal(sockets.length, 2, 'segundo comando abriu uma sessão nova');

    sockets[1].ev.emit('connection.update', { qr: 'qr-da-sessao-nova' });
    await novo;
    assert.equal(supervisor.sessoes.get('inst')?.sock, sockets[1]);

    // O primeiro comando só falha agora, muito depois de a sessão nova existir.
    await espera(220);
    await antigo;

    assert.equal(supervisor.sessoes.get('inst')?.sock, sockets[1], 'sessão nova continua registrada');
    assert.equal(supervisor.sessoes.get('inst')?.status, 'connecting');
  } finally {
    await supervisor.encerrarTudo();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
