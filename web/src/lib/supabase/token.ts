'use server';

import { criarClienteServidor } from '@/lib/supabase/servidor';

/**
 * Retorna o access_token da sessão Supabase da pessoa que está logada.
 *
 * Usado apenas pelo cliente para autenticar o WebSocket do Supabase Realtime
 * (broadcast em canal privado exige JWT). O cookie de sessão e httpOnly, então
 * o navegador não pode lê-lo direto; esse endpoint de servidor faz a ponte.
 *
 * Devolve null quando não há sessão ativa.
 */
export async function obterAccessTokenDoSupabase(): Promise<string | null> {
  const supabase = await criarClienteServidor();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  const { data: sessao } = await supabase.auth.getSession();
  return sessao.session?.access_token ?? null;
}
