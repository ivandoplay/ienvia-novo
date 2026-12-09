-- Recuperação de histórico: uma execução por chip, com reserva que expira e conclusão protegida.
--
-- Antes, o worker dava "lock" atualizando updated_at. Outra execução lia ese novo valor e reivindicava
-- o mesmo job enquanto a primeira ainda falava com a Evolution; as duas buscavam a mesma página e a
-- última gravação vencia, podendo pular ou repetir páginas. A reserva abaixo é uma condição de
-- corrida atômica no próprio banco: só um worker recebe `claimed = true`, e a reserva expira sozinha
-- se o processo morrer (nada fica travado para sempre). A conclusão só é aceita por quem ainda é o
-- dono da reserva, então um worker atrasado não sobrescreve o cursor de outro.
-- Ações de quem usa o painel (request_evolution_history) continuam intactas: pedir de novo agenda.
-- A espera por histórico vazio conta tentativas desde a primeira tentativa desta rodada
-- (fresh_start_at), não desde sempre; sem isso, um job que já passou de 11 tentativas no passado
-- falharia na primeira espera de uma nova rodada.

alter table public.evolution_history_recovery
  add column if not exists lease_owner text,
  add column if not exists lease_expires_at timestamptz,
  add column if not exists fresh_start_at timestamptz;

alter table public.evolution_history_recovery
  drop constraint if exists evolution_history_recovery_status_check;
alter table public.evolution_history_recovery
  add constraint evolution_history_recovery_status_check check(status in ('pending','done','partial','failed'));

create or replace function public.claim_evolution_history_recovery(
  p_instance_id uuid,
  p_owner text,
  p_lease_seconds integer default 90
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.evolution_history_recovery%rowtype;
  v_lease integer := greatest(30, least(coalesce(p_lease_seconds, 90), 900));
begin
  if p_instance_id is null or p_owner is null or char_length(p_owner) not between 1 and 120 then
    raise exception 'Invalid lease owner' using errcode = '22023';
  end if;

  update public.evolution_history_recovery j
  set lease_owner = p_owner,
      lease_expires_at = now() + make_interval(secs => v_lease),
      updated_at = now()
  where j.instance_id = p_instance_id
    and j.status = 'pending'
    and (j.lease_expires_at is null or j.lease_expires_at <= now())
  returning j.* into v_job;

  if not found then
    return jsonb_build_object('claimed', false);
  end if;

  return jsonb_build_object(
    'claimed', true,
    'job', to_jsonb(v_job) || jsonb_build_object(
      'lease_owner', v_job.lease_owner,
      'lease_expires_at', v_job.lease_expires_at
    )
  );
end;
$$;

-- p_next: true avança o cursor (página preservada); p_next: false mantém o cursor.
-- p_status: null mantém pendente; 'done'/'partial'/'failed' encerram; 'waiting' mantém pendente.
create or replace function public.complete_evolution_history_recovery(
  p_instance_id uuid,
  p_owner text,
  p_next boolean,
  p_status text,
  p_pending_identity_count integer default null,
  p_last_error text default null,
  p_synced_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer;
  v_status text := coalesce(p_status, 'pending');
begin
  if p_instance_id is null or p_owner is null or char_length(p_owner) not between 1 and 120 then
    raise exception 'Invalid lease owner' using errcode = '22023';
  end if;
  if v_status not in ('pending','done','partial','failed') then
    raise exception 'Invalid status' using errcode = '22023';
  end if;

  update public.evolution_history_recovery j
  set next_page = case when p_next then j.next_page + 1 else j.next_page end,
      status = v_status,
      attempts = case when v_status in ('pending','failed') then j.attempts + 1 else 0 end,
      fresh_start_at = case when v_status = 'pending' then coalesce(j.fresh_start_at, now()) else null end,
      last_error = p_last_error,
      pending_identity_count = coalesce(p_pending_identity_count, j.pending_identity_count),
      last_synced_at = coalesce(p_synced_at, j.last_synced_at),
      lease_owner = null,
      lease_expires_at = null,
      updated_at = now()
  where j.instance_id = p_instance_id
    and j.lease_owner = p_owner
    and j.lease_expires_at > now()
  returning 1 into v_updated;

  return jsonb_build_object('completed', coalesce(v_updated, 0) = 1);
end;
$$;

-- Libera a reserva sem mexer no cursor, para o próximo worker tentar de novo já.
create or replace function public.release_evolution_history_recovery(p_instance_id uuid, p_owner text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer;
begin
  update public.evolution_history_recovery j
  set lease_owner = null, lease_expires_at = null, updated_at = now()
  where j.instance_id = p_instance_id and j.lease_owner = p_owner
  returning 1 into v_updated;
  return jsonb_build_object('released', coalesce(v_updated, 0) = 1);
end;
$$;

create or replace function public.reset_evolution_history_attempts(p_instance_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated integer;
begin
  update public.evolution_history_recovery j
  set attempts = 0, fresh_start_at = null
  where j.instance_id = p_instance_id
  returning 1 into v_updated;
  return jsonb_build_object('reset', coalesce(v_updated, 0) = 1);
end;
$$;

revoke all on function public.reset_evolution_history_attempts(uuid) from public, anon, authenticated;
grant execute on function public.reset_evolution_history_attempts(uuid) to service_role;

revoke all on function public.claim_evolution_history_recovery(uuid,text,integer) from public, anon, authenticated;
revoke all on function public.complete_evolution_history_recovery(uuid,text,boolean,text,integer,text,timestamptz) from public, anon, authenticated;
revoke all on function public.release_evolution_history_recovery(uuid,text) from public, anon, authenticated;
grant execute on function public.claim_evolution_history_recovery(uuid,text,integer) to service_role;
grant execute on function public.complete_evolution_history_recovery(uuid,text,boolean,text,integer,text,timestamptz) to service_role;
grant execute on function public.release_evolution_history_recovery(uuid,text) to service_role;

-- "Pedir histórico de novo" no painel/fluxo de conexão continua funcionando: agenda de novo e limpa
-- a reserva anterior. A assinatura, o retorno e as permissões permanecem exatamente os mesmos.
-- O cursor continua sendo recomeçado quando o job não estava pendente (mesma regra de antes).
create or replace function public.request_evolution_history(p_instance_name text, p_token_sha256 text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare inst uuid;
begin
  select i.id into inst
  from private.evolution_webhook_auth a
  join public.instances i on i.id = a.instance_id and i.workspace_id = a.workspace_id
  where i.provider_instance_name = p_instance_name and a.token_sha256 = p_token_sha256
    and i.engine = 'evolution' and i.status <> 'revoked';
  if inst is null then return jsonb_build_object('result','unauthorized'); end if;
  insert into public.evolution_history_recovery(instance_id,instance_name,token_sha256) values(inst,p_instance_name,p_token_sha256)
  on conflict(instance_id) do update set
    token_sha256 = excluded.token_sha256,
    status = 'pending',
    next_page = case when public.evolution_history_recovery.status = 'pending' then public.evolution_history_recovery.next_page else 1 end,
    attempts = 0,
    pending_identity_count = case when public.evolution_history_recovery.status = 'pending' then public.evolution_history_recovery.pending_identity_count else 0 end,
    fresh_start_at = null,
    lease_owner = null,
    lease_expires_at = null,
    updated_at = now();
  return jsonb_build_object('result','queued');
end;
$$;
revoke all on function public.request_evolution_history(text,text) from public, anon, authenticated;
grant execute on function public.request_evolution_history(text,text) to service_role;
