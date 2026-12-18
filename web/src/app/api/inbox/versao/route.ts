import { lerConfigSupabase } from '@/lib/env';
import { ehIdentificador } from '@/lib/instancias/regras';
import { criarClienteServidor } from '@/lib/supabase/servidor';

/**
 * "Mudou alguma coisa na Inbox?" A tela aberta pergunta isto a cada poucos segundos e só recarrega
 * quando a resposta muda. É de propósito a consulta mais barata do painel: uma única ida ao banco.
 *
 * Esta rota não passa pelo proxy (src/proxy.ts). Quem confere a pessoa é o próprio banco: o pedido
 * vai com a sessão dela e a função read_my_inbox_version só responde a quem participa da empresa.
 */
export const dynamic = 'force-dynamic';

const responder = (status: number, corpo: Record<string, unknown>) =>
  Response.json(corpo, { status, headers: { 'cache-control': 'no-store' } });

export async function GET(pedido: Request): Promise<Response> {
  const workspaceId = new URL(pedido.url).searchParams.get('w');
  if (!ehIdentificador(workspaceId)) return responder(400, { erro: 'pedido inválido' });
  if (!lerConfigSupabase()) return responder(503, { erro: 'painel sem configuração' });

  const supabase = await criarClienteServidor();
  const { data, error, status } = await supabase.rpc('read_my_inbox_version', { p_workspace_id: workspaceId });

  if (error) {
    // Uma permissão negada também pode ocorrer com a pessoa ainda logada (por exemplo,
    // falha de permissão em uma tabela). Não transformar todo 42501/403 em logout.
    if (status === 401 || status === 403 || error.code === '42501') {
      const { data: autenticacao, error: erroDeAutenticacao } = await supabase.auth.getUser();
      if (autenticacao.user && !erroDeAutenticacao) {
        console.error('[inbox] versão indisponível apesar da sessão válida:', { status, codigo: error.code });
        return responder(503, { erro: 'não foi possível conferir' });
      }
      // Uma falha temporária no serviço de autenticação não prova que a sessão acabou.
      if (erroDeAutenticacao && erroDeAutenticacao.status !== 400 && erroDeAutenticacao.status !== 401 && erroDeAutenticacao.status !== 403 && erroDeAutenticacao.name !== 'AuthSessionMissingError') {
        console.error('[inbox] não foi possível conferir a sessão:', { status: erroDeAutenticacao.status });
        return responder(503, { erro: 'não foi possível conferir' });
      }
      return responder(401, { erro: 'Faça login para continuar.' });
    }
    console.error('[inbox] não foi possível ler a versão:', { status, codigo: error.code });
    return responder(500, { erro: 'não foi possível conferir' });
  }
  return responder(200, { versao: typeof data === 'string' ? data : '' });
}
