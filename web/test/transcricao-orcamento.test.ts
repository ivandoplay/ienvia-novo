import { afterEach, describe, expect, test, vi } from 'vitest';

const dubles = vi.hoisted(() => ({
  config: { groq_ciphertext: 'cifra-fixture', gemini_fallback: true },
  transcrever: vi.fn(),
}));
vi.mock('@/lib/supabase/servico', () => ({
  criarClienteDeServico: () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: dubles.config, error: null }) }) }) }),
    rpc: async () => ({ data: { gemini: 'cifra-fixture' }, error: null }),
  }),
}));
vi.mock('@/lib/ia/cofre', () => ({ contextoDaChaveDeIa: () => 'fixture', decifrar: () => 'chave-fixture', lerChaveDoCofre: () => 'cofre-fixture' }));
vi.mock('@/lib/ia/provedores', () => ({ transcreverAudio: dubles.transcrever }));
import { transcreverDaEmpresa } from '@/lib/ia/transcricao';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
describe('orçamento de transcrição compartilhado (somente dublês)', () => {
  test('não chama provedor quando não resta orçamento', async () => {
    const buscar = vi.fn(); vi.stubGlobal('fetch', buscar);
    await expect(transcreverDaEmpresa('workspace-fixture', new Uint8Array([1]), 'audio/ogg', { tempoLimiteMs: 0 })).rejects.toThrow('Tempo');
    expect(buscar).not.toHaveBeenCalled();
    expect(dubles.transcrever).not.toHaveBeenCalled();
  });
  test('Gemini recebe apenas o tempo restante após a tentativa Groq', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_000);
    vi.stubGlobal('fetch', vi.fn(async () => {
      vi.setSystemTime(Date.now() + 2_000);
      return new Response('{}', { status: 503 });
    }));
    dubles.transcrever.mockResolvedValue({ texto: 'fixture', modelo: 'fixture' });
    await transcreverDaEmpresa('workspace-fixture', new Uint8Array([1]), 'audio/ogg', { tempoLimiteMs: 3_000 });
    expect(dubles.transcrever).toHaveBeenCalledWith(expect.objectContaining({ tempoLimiteMs: 1_000 }));
  });
  test('não inicia reserva Gemini quando Groq esgota o orçamento', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_000);
    vi.stubGlobal('fetch', vi.fn(async () => {
      vi.setSystemTime(Date.now() + 3_000);
      return new Response('{}', { status: 503 });
    }));
    await expect(transcreverDaEmpresa('workspace-fixture', new Uint8Array([1]), 'audio/ogg', { tempoLimiteMs: 3_000 })).rejects.toThrow('Tempo');
    expect(dubles.transcrever).not.toHaveBeenCalled();
  });
});
