import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';
import { criarBanco, PASTA_MIGRACOES } from './helpers/banco';

const migracao = '20261128160000_contacts_directory_tag_filter.sql';
test('upgrade incremental recupera instalação intermediária com sete argumentos opcionais, sem ambiguidade', async () => {
  const banco = await criarBanco({ ate: '20261128150000_campaign_rhythm_visibility.sql' });
  try {
    // Simula a assinatura intermediária que podia coexistir com a antiga de seis argumentos.
    await banco.db.exec(`create function public.read_my_contacts_directory(
      p_workspace_id uuid,p_search text default null,p_phones text[] default '{}',
      p_filter text default 'all',p_limit integer default 60,p_offset integer default 0,p_tag_id uuid default null
    ) returns jsonb language sql stable security invoker set search_path = '' as $$select '{}'::jsonb$$;`);
    const sql = await fs.readFile(path.join(PASTA_MIGRACOES, migracao), 'utf8');
    await banco.db.exec(sql);
    // Reaplicar não deixa overload ambíguo nem remove a assinatura legada.
    await banco.db.exec(sql);
    const assinaturas = await banco.db.query<{ argumentos: number; opcionais: number }>(`
      select pronargs::integer as argumentos, pronargdefaults::integer as opcionais
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='read_my_contacts_directory'
      order by pronargs
    `);
    expect(assinaturas.rows).toEqual([{ argumentos: 6, opcionais: 5 }, { argumentos: 7, opcionais: 0 }]);
    await banco.comoAnonimo(async () => {
      expect(await banco.esperarErro(() => banco.db.query(`select public.read_my_contacts_directory(null::uuid)`))).toMatch(/permission denied/);
      expect(await banco.esperarErro(() => banco.db.query(`select public.read_my_contacts_directory(null::uuid,null,'{}','all',60,0,null)`))).toMatch(/permission denied/);
    });
  } finally {
    await banco.fechar();
  }
});
