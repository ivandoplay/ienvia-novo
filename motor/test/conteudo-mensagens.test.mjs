import assert from 'node:assert/strict';
import test from 'node:test';
import { extrairConteudoMensagemBaileys, normalizarTimestampMsg } from '../src/sessoes.mjs';
import { ignorarConversa } from '../src/fila-historico.mjs';

test('documento com legenda é desembrulhado e preserva texto e arquivo', () => {
  const msg = {
    key: { id: 'doc-1', remoteJid: '558681638438@s.whatsapp.net' },
    message: {
      documentWithCaptionMessage: {
        message: {
          documentMessage: { mimetype: 'application/pdf', fileName: 'contrato.pdf', fileLength: 2048, caption: 'Segue o contrato.' },
        },
      },
    },
  };
  const resultado = extrairConteudoMensagemBaileys(msg);
  assert.equal(resultado.text, 'Segue o contrato.');
  assert.equal(resultado.media.kind, 'document');
  assert.equal(resultado.media.file_name, 'contrato.pdf');
});

test('respostas de botão, lista e modelo viram texto em vez de mensagem vazia', () => {
  const chave = { key: { id: 'x', remoteJid: '558681638438@s.whatsapp.net' } };
  const botao = extrairConteudoMensagemBaileys({ ...chave, message: { buttonsResponseMessage: { selectedDisplayText: 'Quero o plano Pro' } } });
  assert.equal(botao.text, 'Quero o plano Pro');

  const lista = extrairConteudoMensagemBaileys({ ...chave, message: { listResponseMessage: { title: 'Plano Premium' } } });
  assert.equal(lista.text, 'Plano Premium');

  const modelo = extrairConteudoMensagemBaileys({ ...chave, message: { templateButtonReplyMessage: { selectedDisplayText: 'Falar com humano' } } });
  assert.equal(modelo.text, 'Falar com humano');
});

test('vídeo-note (PTV) é tratado como vídeo, sem perder a duração', () => {
  const resultado = extrairConteudoMensagemBaileys({
    key: { id: 'ptv-1', remoteJid: '558681638438@s.whatsapp.net' },
    message: { ptvMessage: { mimetype: 'video/mp4', seconds: 7, fileLength: 900000 } },
  });
  assert.equal(resultado.media.kind, 'video');
  assert.equal(resultado.media.duration, 7);
});

test('timestamp em Long do protobuf mantém a data real em vez de virar "agora"', () => {
  const segundos = 1795129652;
  const timestamp = { low: segundos >>> 0, high: 0, unsigned: true };
  assert.equal(normalizarTimestampMsg(timestamp), new Date(segundos * 1000).toISOString());
});

test('ver uma vez dentro de mensagem efêmera é descartado sem ir para a fila', () => {
  const msg = {
    key: { id: 'visto-1', remoteJid: '558681638438@s.whatsapp.net' },
    message: { ephemeralMessage: { message: { viewOnceMessageV2: { message: { imageMessage: { mimetype: 'image/jpeg' } } } } } },
  };
  assert.equal(extrairConteudoMensagemBaileys(msg), null);
  assert.equal(ignorarConversa({ msg: JSON.stringify(msg) }), true);
});

