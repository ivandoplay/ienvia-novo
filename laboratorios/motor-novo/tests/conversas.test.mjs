import test from "node:test";
import assert from "node:assert/strict";
import {
  criarEstado,
  jidIndividual,
  registrarMensagem,
  resumo,
} from "../src/conversas.mjs";
const msg = (overrides = {}) => ({
  id: "real-1",
  jid: "5511999990001@s.whatsapp.net",
  fromMe: false,
  timestamp: 1000,
  source: "live",
  kind: "message",
  ...overrides,
});
test("somente conversas individuais", () => {
  assert.equal(jidIndividual("123@g.us"), null);
  assert.equal(jidIndividual("status@broadcast"), null);
  assert.equal(jidIndividual("123@newsletter"), null);
  assert.equal(
    jidIndividual("5511999990001:2@s.whatsapp.net"),
    "5511999990001@s.whatsapp.net",
  );
});
test("entrada conta como sem resposta sem depender da leitura ou conteúdo", () => {
  const e = registrarMensagem(
    criarEstado(),
    msg({ automatica: true, read: true }),
  );
  assert.equal(resumo(e).semRespostaObservadas, 1);
  assert.equal(resumo(e).totalDaContaConfirmado, false);
});
test("resposta do dono encerra pendência observada", () => {
  let e = registrarMensagem(criarEstado(), msg());
  e = registrarMensagem(
    e,
    msg({ id: "resposta", fromMe: true, timestamp: 2000 }),
  );
  assert.equal(resumo(e).semRespostaObservadas, 0);
});
test("histórico mais antigo não sobrescreve resposta mais recente", () => {
  let e = registrarMensagem(
    criarEstado(),
    msg({ fromMe: true, timestamp: 2000 }),
  );
  e = registrarMensagem(
    e,
    msg({ id: "antiga", timestamp: 500, source: "history" }),
  );
  assert.equal(resumo(e).semRespostaObservadas, 0);
});
test("evento repetido não duplica e não muda estado", () => {
  const e = registrarMensagem(criarEstado(), msg());
  assert.equal(registrarMensagem(e, msg()), e);
});
test("empate de timestamp entre sentidos não inventa ordem", () => {
  let e = registrarMensagem(criarEstado(), msg());
  e = registrarMensagem(e, msg({ id: "outro", fromMe: true }));
  assert.equal(resumo(e).ordemIndeterminada, 1);
  assert.equal(resumo(e).semRespostaObservadas, 0);
});
test("protocolo não gera conversa", () => {
  assert.equal(
    resumo(registrarMensagem(criarEstado(), msg({ kind: "protocol" })))
      .conversasObservadas,
    0,
  );
});
test("LID não vira telefone inventado", () => {
  const e = registrarMensagem(criarEstado(), msg({ jid: "123456789@lid" }));
  assert.equal(Object.values(e.conversas)[0].jid, "123456789@lid");
});
