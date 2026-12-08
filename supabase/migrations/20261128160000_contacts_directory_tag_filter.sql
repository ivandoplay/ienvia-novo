-- Evolução incremental do contrato CRM. Não aplicar automaticamente em produção.
-- Compatível com instalação antiga (6 argumentos) e checkout intermediário com 7.
-- Restrict impede apagar dependências externas desconhecidas; tudo é transacional.
begin;
drop function if exists public.read_my_contacts_directory(uuid,text,text[],text,integer,integer,uuid) restrict;

create or replace function public.read_my_contacts_directory(
  p_workspace_id uuid,
  p_search text,
  p_phones text[],
  p_filter text,
  p_limit integer,
  p_offset integer,
  p_tag_id uuid
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 60), 1), 150);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_pattern text;
  v_phones text[] := array[]::text[];
  v_filter text := coalesce(nullif(btrim(p_filter), ''), 'all');
  v_rows jsonb;
  v_total integer;
begin
  if auth.uid() is null or not private.is_workspace_member(p_workspace_id) then
    raise exception 'Workspace membership required' using errcode = '42501';
  end if;
  if v_filter not in ('all','named','ignored','blocked','manual') then
    raise exception 'Unsupported contacts filter' using errcode = '22023';
  end if;
  if v_search is not null then
    if char_length(v_search) > 80 then raise exception 'Search text too long' using errcode = '22023'; end if;
    v_pattern := '%' || replace(replace(replace(v_search, '!', '!!'), '%', '!%'), '_', '!_') || '%';
    select coalesce(array_agg(distinct t.x), array[]::text[]) into v_phones
    from unnest(coalesce(p_phones, array[]::text[])) as t(x)
    where t.x ~ '^[0-9]{4,20}$';
  end if;

  select count(*)::integer into v_total
  from public.contacts ct
  where ct.workspace_id = p_workspace_id
    and ct.erased_at is null
    and (v_filter = 'all'
         or (v_filter = 'named' and btrim(ct.display_name) <> '')
         or (v_filter = 'ignored' and ct.ai_ignored)
         or (v_filter = 'blocked' and ct.is_blocked)
         or (v_filter = 'manual' and ct.channel = 'manual'))
    and (p_tag_id is null or exists (
      select 1 from public.contact_tags ctg
      where ctg.workspace_id = ct.workspace_id and ctg.contact_id = ct.id and ctg.tag_id = p_tag_id))
    and (v_pattern is null
         or ct.display_name ilike v_pattern escape '!'
         or ct.company ilike v_pattern escape '!'
         or ct.city ilike v_pattern escape '!'
         or ct.email ilike v_pattern escape '!'
         or ct.notes ilike v_pattern escape '!'
         or exists (select 1 from unnest(v_phones) as p(x) where position(p.x in coalesce(ct.phone_e164, '')) > 0));

  select coalesce(jsonb_agg(to_jsonb(r) order by r.updated_at desc, r.id desc), '[]'::jsonb)
  into v_rows
  from (
    select ct.id, ct.display_name, ct.phone_e164, ct.email, ct.company, ct.document_id,
           ct.city, ct.lead_source, ct.notes, ct.ai_ignored, ct.is_blocked,
           ct.channel, ct.instance_id, ct.created_at, ct.updated_at,
           i.display_name as instance_name,
           (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'color', t.color) order by lower(t.name), t.id), '[]'::jsonb)
            from public.contact_tags ctg
            join public.crm_tags t on t.workspace_id = ctg.workspace_id and t.id = ctg.tag_id
            where ctg.workspace_id = ct.workspace_id and ctg.contact_id = ct.id) as tags,
           (select c.id from public.conversations c
            where c.workspace_id = ct.workspace_id and c.contact_id = ct.id
            order by (c.stage <> 'archived') desc, c.activity_at desc, c.id desc limit 1) as conversation_id,
           (select c.crm_stage from public.conversations c
            where c.workspace_id = ct.workspace_id and c.contact_id = ct.id
            order by (c.stage <> 'archived') desc, c.activity_at desc, c.id desc limit 1) as crm_stage,
           (select c.deal_value from public.conversations c
            where c.workspace_id = ct.workspace_id and c.contact_id = ct.id
            order by (c.stage <> 'archived') desc, c.activity_at desc, c.id desc limit 1) as deal_value,
           (select c.deal_status from public.conversations c
            where c.workspace_id = ct.workspace_id and c.contact_id = ct.id
            order by (c.stage <> 'archived') desc, c.activity_at desc, c.id desc limit 1) as deal_status
    from public.contacts ct
    left join public.instances i on i.workspace_id = ct.workspace_id and i.id = ct.instance_id
    where ct.workspace_id = p_workspace_id
      and ct.erased_at is null
      and (v_filter = 'all'
           or (v_filter = 'named' and btrim(ct.display_name) <> '')
           or (v_filter = 'ignored' and ct.ai_ignored)
           or (v_filter = 'blocked' and ct.is_blocked)
           or (v_filter = 'manual' and ct.channel = 'manual'))
      and (p_tag_id is null or exists (
        select 1 from public.contact_tags ctg
        where ctg.workspace_id = ct.workspace_id and ctg.contact_id = ct.id and ctg.tag_id = p_tag_id))
      and (v_pattern is null
           or ct.display_name ilike v_pattern escape '!'
           or ct.company ilike v_pattern escape '!'
           or ct.city ilike v_pattern escape '!'
           or ct.email ilike v_pattern escape '!'
           or ct.notes ilike v_pattern escape '!'
           or exists (select 1 from unnest(v_phones) as p(x) where position(p.x in coalesce(ct.phone_e164, '')) > 0))
    order by ct.updated_at desc, ct.id desc
    limit v_limit offset v_offset
  ) r;

  return jsonb_build_object('contacts', v_rows, 'total', v_total, 'has_more', v_offset + v_limit < v_total);
end;
$$;

-- A assinatura antiga continua disponível, com defaults e sem ambiguidade na resolução.
create or replace function public.read_my_contacts_directory(
  p_workspace_id uuid,
  p_search text default null,
  p_phones text[] default '{}',
  p_filter text default 'all',
  p_limit integer default 60,
  p_offset integer default 0
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select public.read_my_contacts_directory(p_workspace_id,p_search,p_phones,p_filter,p_limit,p_offset,null::uuid);
$$;
revoke all on function public.read_my_contacts_directory(uuid,text,text[],text,integer,integer) from public, anon;
revoke all on function public.read_my_contacts_directory(uuid,text,text[],text,integer,integer,uuid) from public, anon;
grant execute on function public.read_my_contacts_directory(uuid,text,text[],text,integer,integer) to authenticated;
grant execute on function public.read_my_contacts_directory(uuid,text,text[],text,integer,integer,uuid) to authenticated;
commit;
