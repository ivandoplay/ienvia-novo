/**
 * Worker de recuperação de histórico: uma execução por chip.
 *
 * A reserva (lease) é do banco; aqui o banco é de mentira, mas ele implementa as MESMAS regras da
 * migração `20261128170000_history_recovery_lease.sql` (claim atômico, expiração, conclusão só pelo
 * dono). Assim o teste prova o contrato do worker — inclusive a corrida de duas execuções — sem
 * banco real, e o contrato SQL é provado à parte em supabase/tests/historico-recuperacao.test.ts.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';

const m = vi.hoisted(() => ({
  db: null as unknown,
  buscar: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@/lib/supabase/servico', () => ({ criarClienteDeServico: () => m.db }));
vi.mock('@/lib/evolution/cliente', () => ({ buscarPaginaHistorico: m.buscar }));

import { recuperarHistoricoEvolution } from '@/lib/evolution/historico';

interface Job {
  instance_id: string;
  instance_name: string;
  token_sha256: string;
  status: 'pending' | 'done' | 'partial' | 'failed';
  next_page: number;
  attempts: number;
  pending_identity_count: number;
  last_error: string | null;
  lease_owner: string | null;
  lease_until: number;
  updated_at: string;
}

/** Banco de mentira fiel às regras da migração. */
function bancoFalso(job: Job) {
  const chamadas: { funcao: string; params: Record<string, unknown> }[] = [];
  const rpc = async (funcao: string, params: Record<string, unknown>) => {
    chamadas.push({ funcao, params });
    if (funcao === 'claim_evolution_history_recovery') {
      if (job.status !== 'pending' || job.lease_until > Date.now()) return { data: { claimed: false }, error: null };
      job.lease_owner = String(params.p_owner);
      job.lease_until = Date.now() + Number(params.p_lease_seconds ?? 90) * 1000;
      return { data: { claimed: true, job: structuredClone(job) }, error: null };
    }
    if (funcao === 'complete_evolution_history_recovery') {
      const dono = job.lease_owner === params.p_owner && job.lease_until > Date.now();
      if (!dono) return { data: { completed: false }, error: null };
      if (params.p_next) job.next_page += 1;
      job.status = params.p_status as Job['status'];
      if (job.status === 'pending' || job.status === 'failed') job.attempts += 1;
      else job.attempts = 0;
      job.last_error = (params.p_last_error as string | null) ?? null;
      if (typeof params.p_pending_identity_count === 'number') job.pending_identity_count = params.p_pending_identity_count;
      job.lease_owner = null;
      job.lease_until = 0;
      return { data: { completed: true }, error: null };
    }
    return { data: { result: 'accepted' }, error: null };
  };

  const from = (tabela: string) => {
    let atualizacao: Record<string, unknown> | null = null;
    const q: Record<string, unknown> = {
      select: () => q,
      eq: () => q,
      order: () => q,
      limit: () => q,
      update: (valores: Record<string, unknown>) => { atualizacao = valores; return q; },
      maybeSingle: async () => tabela === 'instances'
        ? { data: { status: 'connected', provider_instance_name: job.instance_name }, error: null }
        : { data: null, error: null },
      then: (resolver: (v: unknown) => unknown, rejeitar?: (e: unknown) => unknown) => {
        let dados: unknown[] = [];
        if (tabela === 'evolution_history_recovery') {
          if (atualizacao) Object.assign(job, atualizacao);
          dados = job.status === 'pending' ? [structuredClone(job)] : [];
        }
        return Promise.resolve({ data: dados, error: null }).then(resolver, rejeitar);
      },
    };
    return q;
  };

  return { rpc, from, chamadas, job };
}

function jobBase(): Job {
  return {
    instance_id: 'inst-1',
    instance_name: 'chip-1',
    token_sha256: 'a'.repeat(64),
    status: 'pending',
    next_page: 1,
    attempts: 0,
    pending_identity_count: 0,
    last_error: null,
    lease_owner: null,
    lease_until: 0,
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('recuperação de histórico com reserva exclusiva', () => {
  test('duas execuções simultâneas: só uma busca a página na Evolution', async () => {
    const banco = bancoFalso(jobBase());
    m.db = banco;
    let liberar!: () => void;
    const pausa = new Promise<void>((r) => { liberar = r; });
    let iniciou!: () => void;
    const primeiraBusca = new Promise<void>((r) => { iniciou = r; });
    m.buscar.mockImplementation(async () => {
      iniciou();
      await pausa;
      return { registros: [{ key: { id: 'm1', remoteJid: '5511@s.whatsapp.net' }, message: { conversation: 'oi' } }], ultima: true };
    });

    const a = recuperarHistoricoEvolution();
    await primeiraBusca;
    const b = recuperarHistoricoEvolution();
    await b;
    expect(m.buscar).toHaveBeenCalledTimes(1);
    liberar();
    await a;
    expect(m.buscar).toHaveBeenCalledTimes(1);
    expect(banco.job.status).toBe('done');
    expect(banco.job.next_page).toBe(2);
    expect(banco.job.lease_owner).toBeNull();
  });

  test('reserva expirada não deixa o chip travado: a execução seguinte assume e conclui', async () => {
    const banco = bancoFalso(jobBase());
    banco.job.lease_owner = 'execucao-morta';
    banco.job.lease_until = Date.now() - 1000;
    m.db = banco;
    m.buscar.mockResolvedValue({ registros: [{ key: { id: 'm1', remoteJid: '5511@s.whatsapp.net' }, message: { conversation: 'oi' } }], ultima: true });

    await recuperarHistoricoEvolution();
    expect(m.buscar).toHaveBeenCalledTimes(1);
    expect(banco.job.status).toBe('done');
  });

  test('conclusão atrasada de quem perdeu a reserva não sobrescreve o cursor', async () => {
    const banco = bancoFalso(jobBase());
    m.db = banco;
    m.buscar.mockResolvedValue({ registros: [{ key: { id: 'm1', remoteJid: '5511@s.whatsapp.net' }, message: { conversation: 'oi' } }], ultima: false });

    // A primeira execução reserva e fica pendurada; o banco "expira" a reserva e outro assume.
    let liberar!: () => void;
    const pausa = new Promise<void>((r) => { liberar = r; });
    m.buscar.mockImplementationOnce(async () => {
      await pausa;
      return { registros: [{ key: { id: 'm1', remoteJid: '5511@s.whatsapp.net' }, message: { conversation: 'oi' } }], ultima: false };
    });
    const atrasada = recuperarHistoricoEvolution();
    await vi.waitFor(() => expect(m.buscar).toHaveBeenCalledTimes(1));
    banco.job.lease_owner = 'outra-execucao';
    banco.job.lease_until = Date.now() + 60_000;
    banco.job.next_page = 5;
    liberar();
    await atrasada;

    // A conclusão da execução atrasada foi recusada; o cursor da outra permanece.
    expect(banco.job.next_page).toBe(5);
    expect(banco.job.lease_owner).toBe('outra-execucao');
    expect(banco.chamadas.some((c) => c.funcao === 'complete_evolution_history_recovery')).toBe(true);
  });

  test('página vazia na primeira tentativa mantém o cursor, conta tentativa e não desiste antes da hora', async () => {
    vi.useFakeTimers();
    try {
      const banco = bancoFalso(jobBase());
      m.db = banco;
      m.buscar.mockResolvedValue({ registros: [], ultima: true });
      const execucao = recuperarHistoricoEvolution();
      await vi.advanceTimersByTimeAsync(20_000);
      await execucao;
      expect(banco.job.next_page).toBe(1);
      expect(banco.job.status).toBe('pending');
      expect(banco.job.last_error).toBe('waiting_provider_history');
      expect(banco.job.attempts).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test('falha do provedor preserva o cursor e só desiste depois das tentativas de praxe', async () => {
    const banco = bancoFalso({ ...jobBase(), attempts: 0 });
    m.db = banco;
    m.buscar.mockRejectedValue(new Error('Evolution fora'));
    await recuperarHistoricoEvolution();
    expect(banco.job.next_page).toBe(1);
    expect(banco.job.status).toBe('pending');
    expect(banco.job.last_error).toBe('provider_or_storage_error');

    banco.job.attempts = 9; // já teve 9 falhas antes desta
    banco.job.lease_owner = null;
    banco.job.lease_until = 0;
    await recuperarHistoricoEvolution();
    expect(banco.job.status).toBe('failed');
    expect(banco.job.next_page).toBe(1);
  });

  test('pedido do painel continua agendando mesmo com reserva em andamento (request limpa a reserva)', async () => {
    // Regra provada no SQL: request_evolution_history mantém assinatura e comportamento, e limpa a
    // reserva. Aqui só garantimos que o worker não depende do formato antigo (updated_at).
    const banco = bancoFalso(jobBase());
    m.db = banco;
    m.buscar.mockResolvedValue({ registros: [{ key: { id: 'm1', remoteJid: '5511@s.whatsapp.net' }, message: { conversation: 'oi' } }], ultima: true });
    await recuperarHistoricoEvolution();
    const claim = banco.chamadas.find((c) => c.funcao === 'claim_evolution_history_recovery');
    expect(claim?.params).toMatchObject({ p_instance_id: 'inst-1', p_lease_seconds: 90 });
    expect(typeof claim?.params.p_owner).toBe('string');
    expect((claim?.params.p_owner as string).length).toBeGreaterThan(10);
  });
});
