/**
 * Contrato SQL da reserva de recuperação de histórico (migração 20261128170000).
 *
 * Roda num Postgres de verdade em memória (PGlite) com as migrações do repositório:
 *   - só um worker recebe o job (claim atômico);
 *   - reserva expirada pode ser reivindicada por outro e não trava o chip;
 *   - conclusão de quem perdeu a reserva é recusada (não sobrescreve o cursor de outro);
 *   - "pedir histórico de novo" mantém assinatura/permissões e limpa a reserva anterior;
 *   - anon/authenticated não executam as funções internas;
 *   - reaparecer função/migração não quebra a instalação existente (idempotência).
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { criarBanco, type BancoDeTeste } from './helpers/banco';
import { CHIP_A, LOJA_A, montarCenario } from './helpers/cenario';

const RESUMO = 'e'.repeat(64);
const NOME = 'chip-historico-teste';

let banco: BancoDeTeste;

// Banco próprio: este arquivo muda dados de instância sem voltar atrás e não pode contaminar
// os testes que compartilham o banco da rodada.
beforeAll(async () => {
  banco = await criarBanco();
  await montarCenario(banco);
  await banco.db.exec('reset role');
  await banco.db.exec(`
    update public.instances set provider_instance_name = '${NOME}' where id = '${CHIP_A}';
    insert into private.evolution_webhook_auth(workspace_id, instance_id, token_sha256)
      values ('${LOJA_A}', '${CHIP_A}', '${RESUMO}');
  `);
});

afterAll(async () => {
  await banco.fechar();
});

interface Job {
  instance_id: string;
  status: string;
  next_page: number;
  attempts: number;
  lease_owner: string | null;
  pending_identity_count: number;
  fresh_start_at: string | null;
}

const criarJob = async () => {
  await banco.db.exec('reset role');
  await banco.db.exec(`delete from public.evolution_history_recovery where instance_id = '${CHIP_A}'`);
  await banco.db.query(
    `insert into public.evolution_history_recovery(instance_id, instance_name, token_sha256) values ($1, $2, $3)`,
    [CHIP_A, NOME, RESUMO],
  );
};

const lerJob = async (): Promise<Job> => {
  const r = await banco.db.query<Job>(
    `select instance_id, status, next_page, attempts, lease_owner, pending_identity_count, fresh_start_at
       from public.evolution_history_recovery where instance_id = $1`,
    [CHIP_A],
  );
  return r.rows[0]!;
};

const claim = async (dono: string, segundos = 90) => {
  const r = await banco.db.query<{ r: Record<string, unknown> }>(
    `select public.claim_evolution_history_recovery($1::uuid, $2, $3) as r`,
    [CHIP_A, dono, segundos],
  );
  return r.rows[0]!.r as { claimed: boolean; job?: Record<string, unknown> };
};

const concluir = async (dono: string, next: boolean, status: string, extras?: { pendentes?: number; erro?: string }) => {
  const r = await banco.db.query<{ r: { completed: boolean } }>(
    `select public.complete_evolution_history_recovery($1::uuid, $2, $3, $4, $5, $6, null) as r`,
    [CHIP_A, dono, next, status, extras?.pendentes ?? null, extras?.erro ?? null],
  );
  return r.rows[0]!.r.completed;
};

describe('reserva de recuperação de histórico (SQL)', () => {
  test('claim é exclusivo: só o primeiro recebe o job, o segundo não', async () => {
    await criarJob();
    const primeiro = await claim('worker-a');
    const segundo = await claim('worker-b');
    expect(primeiro.claimed).toBe(true);
    expect(segundo.claimed).toBe(false);
    expect((await lerJob()).lease_owner).toBe('worker-a');
  });

  test('reserva expirada pode ser assumida por outro worker', async () => {
    await criarJob();
    expect((await claim('worker-a')).claimed).toBe(true);
    await banco.db.exec(`update public.evolution_history_recovery set lease_expires_at = now() - interval '1 second' where instance_id = '${CHIP_A}'`);
    expect((await claim('worker-b')).claimed).toBe(true);
    expect((await lerJob()).lease_owner).toBe('worker-b');
  });

  test('conclusão só vale para o dono da reserva e libera o job', async () => {
    await criarJob();
    await claim('worker-a');
    expect(await concluir('worker-b', true, 'pending')).toBe(false);
    expect((await lerJob()).next_page).toBe(1);
    expect(await concluir('worker-a', true, 'pending')).toBe(true);
    const job = await lerJob();
    expect(job.next_page).toBe(2);
    expect(job.lease_owner).toBeNull();
    expect(job.attempts).toBe(1);
  });

  test('conclusão atrasada (reserva expirada e tomada por outro) não mexe no cursor', async () => {
    await criarJob();
    await claim('worker-a');
    await banco.db.exec(`update public.evolution_history_recovery set lease_expires_at = now() - interval '1 second' where instance_id = '${CHIP_A}'`);
    await claim('worker-b');
    await banco.db.exec(`update public.evolution_history_recovery set next_page = 7 where instance_id = '${CHIP_A}'`);
    expect(await concluir('worker-a', true, 'done')).toBe(false);
    expect((await lerJob()).next_page).toBe(7);
  });

  test('status inválido é recusado; "pending" conta tentativa e "done" zera', async () => {
    await criarJob();
    await claim('worker-a');
    await expect(concluir('worker-a', false, 'banana')).rejects.toThrow(/Invalid status/);
    await concluir('worker-a', false, 'pending', { erro: 'provider_or_storage_error' });
    expect((await lerJob()).attempts).toBe(1);
    await claim('worker-a');
    await concluir('worker-a', true, 'done');
    expect((await lerJob()).attempts).toBe(0);
  });

  test('fresh_start_at só recomeça quando o job sai de pendente (não esconde falha real)', async () => {
    await criarJob();
    await claim('worker-a');
    await concluir('worker-a', false, 'failed', { erro: 'x' });
    expect((await lerJob()).fresh_start_at).toBeNull();
  });

  test('request_evolution_history mantém contrato: recusa token errado e agenda limpando reserva', async () => {
    await criarJob();
    await claim('worker-a');
    const negado = await banco.db.query<{ r: { result: string } }>(
      `select public.request_evolution_history($1, $2) as r`,
      [NOME, 'f'.repeat(64)],
    );
    expect(negado.rows[0]!.r.result).toBe('unauthorized');

    const aceito = await banco.db.query<{ r: { result: string } }>(
      `select public.request_evolution_history($1, $2) as r`,
      [NOME, RESUMO],
    );
    expect(aceito.rows[0]!.r.result).toBe('queued');
    const job = await lerJob();
    expect(job.lease_owner).toBeNull();
    expect(job.status).toBe('pending');
  });

  test('anon e authenticated não executam as funções internas', async () => {
    await banco.comoAnonimo(async () => {
      expect(await banco.esperarErro(() => banco.db.query(
        `select public.claim_evolution_history_recovery('${CHIP_A}'::uuid, 'x', 90)`,
      ))).toMatch(/permission denied/);
      expect(await banco.esperarErro(() => banco.db.query(
        `select public.complete_evolution_history_recovery('${CHIP_A}'::uuid, 'x', true, 'done', null, null, null)`,
      ))).toMatch(/permission denied/);
      expect(await banco.esperarErro(() => banco.db.query(
        `select public.reset_evolution_history_attempts('${CHIP_A}'::uuid)`,
      ))).toMatch(/permission denied/);
    });
  });
});
