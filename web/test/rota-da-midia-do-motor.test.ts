/**
 * Upload de mídia do Motor local para o depósito: o corpo é lido com teto de 25 MB (cancela o
 * restante do stream), e toda conclusão do banco é conferida. Se o banco não confirmar, a rota
 * responde 500 em vez de dizer "ok" — o motor repete e o registro converge.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';

const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  upload: vi.fn(),
}));

vi.mock('@/lib/supabase/servico', () => ({
  criarClienteDeServico: () => ({
    rpc: m.rpc,
    storage: { from: () => ({ upload: m.upload }) },
  }),
}));

const { POST } = await import('@/app/api/motor/midia/route');

const TOKEN = 'a'.repeat(64);
const AUTORIZACAO = {
  result: 'ok',
  workspace_id: 'w0000000-0000-4000-8000-000000000001',
  object_key: 'w/audios/voz.ogg',
  content_type: 'audio/ogg',
};

function pedido(corpo: BodyInit | null, headers: Record<string, string> = {}) {
  return new Request('https://painel.teste.invalid/api/motor/midia?message_id=m1', {
    method: 'POST',
    headers: { 'x-ienvia-motor-token': TOKEN, 'content-type': 'audio/ogg', ...headers },
    body: corpo,
    duplex: 'half',
  } as RequestInit);
}

/** Fluxo que entrega os pedaços somente quando o leitor pedir, como um upload real. */
function fluxo(...pedacos: Uint8Array[]) {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controlador) {
      if (i >= pedacos.length) return controlador.close();
      controlador.enqueue(pedacos[i]!);
      i += 1;
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.rpc.mockResolvedValue({ data: AUTORIZACAO, error: null });
  m.upload.mockResolvedValue({ error: null });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('upload de mídia do motor', () => {
  test('guarda o arquivo e confirma no banco com tamanho e resumo', async () => {
    const r = await POST(pedido(new Uint8Array([1, 2, 3]) as unknown as BodyInit));
    expect(r.status).toBe(200);
    expect(m.upload).toHaveBeenCalledTimes(1);
    expect(m.rpc).toHaveBeenLastCalledWith(
      'complete_media_download',
      expect.objectContaining({ p_outcome: 'stored', p_byte_size: 3 }),
    );
  });

  test('corpo acima de 25 MB é recusado sem guardar, marca too_large e não promete sucesso', async () => {
    const gigante = new Uint8Array(26 * 1024 * 1024 + 1);
    const r = await POST(pedido(gigante as unknown as BodyInit));
    expect(r.status).toBe(413);
    expect(await r.json()).toMatchObject({ too_large: true });
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.rpc).toHaveBeenLastCalledWith(
      'complete_media_download',
      expect.objectContaining({ p_outcome: 'too_large' }),
    );
  });

  test('se o banco falha ao confirmar o limite, responde 500 (motor repete) em vez de fingir sucesso', async () => {
    m.rpc.mockImplementation(async (funcao: string) =>
      funcao === 'complete_media_download'
        ? { data: null, error: { message: 'banco fora' } }
        : { data: AUTORIZACAO, error: null },
    );
    const r = await POST(pedido(new Uint8Array(26 * 1024 * 1024 + 1) as unknown as BodyInit));
    expect(r.status).toBe(500);
    expect(m.upload).not.toHaveBeenCalled();
  });

  test('falha do depósito registra failed e o resultado do registro também é conferido', async () => {
    m.upload.mockResolvedValue({ error: { message: 'sem espaço' } });
    m.rpc.mockImplementation(async (funcao: string) =>
      funcao === 'complete_media_download'
        ? { data: null, error: { message: 'banco fora' } }
        : { data: AUTORIZACAO, error: null },
    );
    const r = await POST(pedido(new Uint8Array([9, 9]) as unknown as BodyInit));
    expect(r.status).toBe(500);
    expect(m.rpc).toHaveBeenLastCalledWith(
      'complete_media_download',
      expect.objectContaining({ p_outcome: 'failed' }),
    );
  });

  test('sucesso do depósito mas confirmação pendente responde 500 com instrução de repetir', async () => {
    m.rpc.mockImplementation(async (funcao: string) =>
      funcao === 'complete_media_download'
        ? { data: null, error: { message: 'tempo esgotado' } }
        : { data: AUTORIZACAO, error: null },
    );
    const r = await POST(pedido(fluxo(new Uint8Array([7]), new Uint8Array([8])) as unknown as BodyInit));
    expect(r.status).toBe(500);
    expect(await r.json()).toMatchObject({ erro: expect.stringMatching(/Repita/) });
  });

  test('corpo vazio é recusado sem tocar no depósito', async () => {
    const r = await POST(pedido(new Uint8Array(0) as unknown as BodyInit));
    expect(r.status).toBe(400);
    expect(m.upload).not.toHaveBeenCalled();
  });

  test('tamanho declarado acima do limite marca too_large antes de ler qualquer corpo', async () => {
    const r = await POST(pedido(null, { 'x-ienvia-media-too-large': String(30 * 1024 * 1024) }));
    expect(r.status).toBe(413);
    expect(await r.json()).toMatchObject({ too_large: true });
    expect(m.rpc).toHaveBeenLastCalledWith(
      'complete_media_download',
      expect.objectContaining({ p_outcome: 'too_large' }),
    );
  });
});
