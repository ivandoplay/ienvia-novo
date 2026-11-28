import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PresencaDeResposta } from '../src/presenca.mjs';

test('leituras pendentes antigas são podadas e não crescem para sempre', () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ienvia-presenca-poda-'));
  try {
    const presenca = new PresencaDeResposta({ rootDir });
    const antiga = Date.now() - 8 * 86400000;
    presenca.fila.guardar('inst:antigo:s.whatsapp.net:1', {
      historical: false,
      instanceId: 'inst',
      key: { id: 'antigo', remoteJid: '558681638438@s.whatsapp.net', fromMe: false },
      receivedAt: antiga,
    });
    presenca.fila.guardar('inst:novo:s.whatsapp.net:2', {
      historical: false,
      instanceId: 'inst',
      key: { id: 'novo', remoteJid: '558681638438@s.whatsapp.net', fromMe: false },
      receivedAt: Date.now(),
    });
    assert.equal(presenca.fila.contagem().live, 2);

    const removidos = presenca.limparExpirados();
    assert.equal(removidos, 1);
    assert.equal(presenca.fila.contagem().live, 1);
    assert.equal(presenca.selecionar('inst', '558681638438@s.whatsapp.net').length, 1);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
