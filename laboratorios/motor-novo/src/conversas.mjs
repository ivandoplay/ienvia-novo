// Implementação nova e independente. Funções puras: sem conexão, envio ou leitura remota.
export function jidIndividual(value) {
  if (typeof value !== "string") return null;
  const jid = value.replace(/:\d+(?=@)/, "");
  return /^\d{5,30}@(s\.whatsapp\.net|lid|hosted\.lid|hosted)$/.test(jid)
    ? jid
    : null;
}
export function registrarMensagem(estado, evento) {
  const jid = jidIndividual(evento?.jid);
  if (
    !jid ||
    typeof evento?.id !== "string" ||
    !evento.id ||
    typeof evento.fromMe !== "boolean" ||
    !Number.isFinite(evento.timestamp) ||
    evento.timestamp <= 0 ||
    !["live", "history"].includes(evento.source)
  )
    throw new TypeError("Evento individual inválido");
  if (evento.kind !== "message") return estado;
  const token = JSON.stringify([jid, evento.id]);
  if (estado.mensagens[token]) return estado;
  const mensagens = { ...estado.mensagens, [token]: { ...evento, jid } };
  const conversas = { ...estado.conversas };
  const anterior = conversas[jid];
  if (!anterior || evento.timestamp > anterior.timestamp)
    conversas[jid] = {
      jid,
      timestamp: evento.timestamp,
      fromMe: evento.fromMe,
      ambigua: false,
    };
  else if (
    evento.timestamp === anterior.timestamp &&
    evento.fromMe !== anterior.fromMe
  )
    conversas[jid] = { ...anterior, ambigua: true };
  return { ...estado, mensagens, conversas };
}
export function criarEstado() {
  return { mensagens: {}, conversas: {}, cobertura: "parcial" };
}
export function resumo(estado) {
  const conversas = Object.values(estado.conversas);
  return {
    conversasObservadas: conversas.length,
    semRespostaObservadas: conversas.filter((c) => !c.fromMe && !c.ambigua)
      .length,
    ordemIndeterminada: conversas.filter((c) => c.ambigua).length,
    cobertura: estado.cobertura,
    totalDaContaConfirmado: false,
  };
}
