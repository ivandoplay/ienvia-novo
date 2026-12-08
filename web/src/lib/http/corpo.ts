/** Leitura limitada por bytes reais, sem confiar em Content-Length. Compatível com Edge. */
export class CorpoGrandeDemais extends Error {
  constructor() { super('Corpo da requisição acima do limite.'); }
}

export async function lerTextoLimitado(pedido: Request, limiteBytes: number): Promise<string> {
  if (!Number.isSafeInteger(limiteBytes) || limiteBytes < 0) throw new RangeError('Limite inválido.');
  const leitor = pedido.body?.getReader();
  if (!leitor) return '';
  const decoder = new TextDecoder();
  let total = 0;
  let texto = '';
  try {
    while (true) {
      const { done, value } = await leitor.read();
      if (done) return texto + decoder.decode();
      total += value.byteLength;
      if (total > limiteBytes) {
        // Cancelamento pode falhar; isso não deve esconder a causa da rejeição.
        await leitor.cancel().catch(() => undefined);
        throw new CorpoGrandeDemais();
      }
      texto += decoder.decode(value, { stream: true });
    }
  } finally {
    leitor.releaseLock();
  }
}
