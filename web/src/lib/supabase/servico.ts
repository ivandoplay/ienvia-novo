import 'server-only';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Cliente Supabase com a chave do SERVIDOR: ignora as regras de acesso por usuário (RLS).
 *
 * Restrito ao servidor. Prefira o cliente de sessão em `servidor.ts`.
 * Há usos internos em webhooks, jobs e ações autenticadas. Em ações/rotas chamadas
 * pelo navegador, validar a sessão e derivar o workspace no servidor ANTES de usar
 * este cliente; conferir também que o recurso pertence àquele workspace.
 * IDs enviados pelo cliente não autorizam acesso. RLS não protege este cliente.
 * Este helper não faz autenticação/autorização: a responsabilidade é da entrada.
 *
 * Devolve `null` quando a chave não foi configurada neste ambiente.
 */
export function criarClienteDeServico(): SupabaseClient | null {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL)?.trim();
  const chave = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY)?.trim();
  if (!url || !chave) return null;
  return createClient(url, chave, { auth: { persistSession: false, autoRefreshToken: false } });
}
