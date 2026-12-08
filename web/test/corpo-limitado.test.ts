import { describe, expect, test, vi } from 'vitest';
import { CorpoGrandeDemais, lerTextoLimitado } from '@/lib/http/corpo';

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
  test('aceita corpo vazio e rejeita limite inválido', async () => {
    expect(await lerTextoLimitado(new Request('https://teste.invalid'), 0)).toBe('');
    await expect(lerTextoLimitado(new Request('https://teste.invalid'), -1)).rejects.toThrow(RangeError);
  });
});
