import { describe, expect, test, vi } from 'vitest';
import { CorpoGrandeDemais, lerBytesLimitados, lerTextoLimitado } from '@/lib/http/corpo';

function pedido(body: ReadableStream<Uint8Array>) {
  return new Request('https://teste.invalid', { method: 'POST', body, duplex: 'half' } as RequestInit);
}
describe('limite de corpo compartilhado por Next e Edge', () => {
  test('decodifica UTF-8 dividido entre chunks sem contar caracteres como bytes', async () => {
    const bytes = new TextEncoder().encode('ação');
    const stream = new ReadableStream<Uint8Array>({ start(c) {
      for (const byte of bytes) c.enqueue(new Uint8Array([byte]));
      c.close();
    } });
    expect(await lerTextoLimitado(pedido(stream), bytes.length)).toBe('ação');
  });
  test('cancela imediatamente ao exceder bytes mesmo sem Content-Length', async () => {
    const cancelar = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new Uint8Array(3)); c.enqueue(new Uint8Array(3)); },
      cancel: cancelar,
    });
    await expect(lerTextoLimitado(pedido(stream), 5)).rejects.toBeInstanceOf(CorpoGrandeDemais);
    expect(cancelar).toHaveBeenCalledTimes(1);
    expect(stream.locked).toBe(false);
  });
  test('não mascara excesso se cancelamento falhar', async () => {
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(2)); }, cancel() { throw new Error('fixture'); } });
    await expect(lerTextoLimitado(pedido(stream), 1)).rejects.toBeInstanceOf(CorpoGrandeDemais);
  });
  test('bytes binários: para no limite e cancela o restante do stream', async () => {
    const cancelar = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new Uint8Array([1, 2])); c.enqueue(new Uint8Array([3, 4, 5, 6])); },
      cancel: cancelar,
    });
    await expect(lerBytesLimitados(pedido(stream), 4)).rejects.toBeInstanceOf(CorpoGrandeDemais);
    expect(cancelar).toHaveBeenCalledTimes(1);
    expect(stream.locked).toBe(false);
  });
  test('bytes binários: monta exatamente o corpo recebido', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new Uint8Array([0, 255])); c.enqueue(new Uint8Array([10])); c.close(); },
    });
    expect([...(await lerBytesLimitados(pedido(stream), 3))]).toEqual([0, 255, 10]);
    expect(await lerBytesLimitados(new Request('https://teste.invalid'), 1)).toHaveLength(0);
    await expect(lerBytesLimitados(new Request('https://teste.invalid'), -1)).rejects.toThrow(RangeError);
  });
  test('aceita corpo vazio e rejeita limite inválido', async () => {
    expect(await lerTextoLimitado(new Request('https://teste.invalid'), 0)).toBe('');
    await expect(lerTextoLimitado(new Request('https://teste.invalid'), -1)).rejects.toThrow(RangeError);
  });
});
