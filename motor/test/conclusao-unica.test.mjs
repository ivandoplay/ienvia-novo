import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SupervisorDeSessoes } from '../src/sessoes.mjs';

test('comando de envio envia um único resultado quando a confirmação da API falha', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ienvia-conclusao-unica-'));
  const confirmacoes = [];
  let envios = 0;

  const supervisor = new SupervisorDeSessoes({
    rootDir,
    panelUrl: 'http://painel.invalido',
    deviceToken: 'token-teste',
    onLog: () => {},
    fetchFn: async (url, opcoes = {}) => {
      if (url.endsWith('/api/motor/comandos')) {
        confirmacoes.push(JSON.parse(opcoes.body || '{}'));
        if (confirmacoes.length === 1) throw new Error('rede indisponível');
      }
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });

  const sock = {
    user: { id: '123456@s.whatsapp.net' },
    end() {},
    sendMessage: async () => {
      envios++;
      return { key: { id: 'wa-1' } };
    },
  };

  supervisor.sessoes.set('inst', { status: 'connected', sock });
  supervisor.conferirDestino = async () => '123456@s.whatsapp.net';

  try {
    await supervisor.executarComando({
      id: 'cmd-1',
      instance_id: 'inst',
      command_type: 'send_text',
      payload: {
        recipient: '123456',
        body_text: 'oi',
        admin_alert_delivery_id: 'teste-alerta',
      },
    });

    assert.equal(envios, 1, 'mensagem enviada uma vez');
    assert.equal(confirmacoes.length, 1, 'só um resultado enviado ao painel');
    assert.equal(confirmacoes[0].command_id, 'cmd-1');
    assert.equal(confirmacoes[0].outcome, 'sent');
    assert.equal(confirmacoes[0].provider_message_id, 'wa-1');
    assert.equal(supervisor.enviosAtivos, 0, 'contador de envios liberado');
  } finally {
    await supervisor.encerrarTudo();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
