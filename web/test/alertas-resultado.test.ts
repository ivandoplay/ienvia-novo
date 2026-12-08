import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
const enviar = vi.hoisted(() => vi.fn());
vi.mock('@/lib/evolution/cliente', () => ({ enviarTexto: enviar }));
import { enviarAlertaViaRpc } from '@/lib/atendente/alertas';
const pronto = { result: 'ready_evolution', delivery_id: 'fixture', provider_instance_name: 'fixture', recipient_whatsapp: '5586999990000' };
function configurar(data: unknown, error: unknown = null, erroConfirmacao: unknown = null) {
  const rpc = vi.fn().mockResolvedValueOnce({ data, error }).mockResolvedValueOnce({ data: null, error: erroConfirmacao });
  return { rpc, chamar: () => enviarAlertaViaRpc({ supabase: { rpc } as unknown as SupabaseClient, workspaceId: 'fixture', kind: 'test', bodyText: 'Fixture sem despacho real' }) };
}
beforeEach(() => { vi.clearAllMocks(); enviar.mockResolvedValue({ situacao: 'enviada', idNoWhatsApp: 'fixture' }); });
describe('resultado explícito de alertas (sem clientes/provedores reais)', () => {
  test('falha ao preparar não informa sucesso nem envia', async () => {
    expect(await configurar(null, { message: 'fixture' }).chamar()).toEqual({ situacao: 'falha', etapa: 'preparo' });
    expect(enviar).not.toHaveBeenCalled();
  });
  test.each(['disabled', 'event_disabled', 'no_whatsapp', 'no_connected_chip', 'duplicate'])('informa %s sem enviar', async result => {
    expect(await configurar({ result }).chamar()).toEqual({ situacao: 'ignorado', motivo: result });
    expect(enviar).not.toHaveBeenCalled();
  });
  test('fila local não é confirmação de entrega', async () => {
    expect(await configurar({ result: 'queued_local', delivery_id: 'fixture' }).chamar()).toEqual({ situacao: 'enfileirado' });
    expect(enviar).not.toHaveBeenCalled();
  });
  test('retorna enviado após envio e persistência sem erro', async () => {
    expect(await configurar(pronto).chamar()).toEqual({ situacao: 'enviado' });
  });
  test('não mascara falha na finalização e não repete despacho', async () => {
    const c = configurar(pronto, null, { message: 'fixture' });
    expect(await c.chamar()).toEqual({ situacao: 'falha', etapa: 'confirmacao' });
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(c.rpc).toHaveBeenCalledTimes(2);
  });
  test('registra incerteza e não repete envio', async () => {
    enviar.mockResolvedValue({ situacao: 'incerta', detalhe: 'timeout fixture' });
    const c = configurar(pronto);
    expect(await c.chamar()).toEqual({ situacao: 'falha', etapa: 'envio' });
    expect(c.rpc.mock.calls[1]?.[1]).toMatchObject({ p_status: 'uncertain' });
    expect(enviar).toHaveBeenCalledTimes(1);
  });
});

test.each(['5586999990000@s.whatsapp.net', '5586999990000'])('aceita apenas contrato individual válido: %s', async recipient_whatsapp => {
  const c = configurar({ ...pronto, recipient_whatsapp });
  expect(await c.chamar()).toEqual({ situacao: 'enviado' });
  expect(enviar).toHaveBeenCalledWith('fixture', '5586999990000', expect.any(String), expect.any(Object));
});
test.each(['12345@g.us', '12345@lid', '+55 86 99999-0000', 'qualquer-texto', ''])('recusa destinatário fora do contrato: %s', async recipient_whatsapp => {
  expect(await configurar({ ...pronto, recipient_whatsapp }).chamar()).toEqual({ situacao: 'falha', etapa: 'preparo' });
  expect(enviar).not.toHaveBeenCalled();
});
