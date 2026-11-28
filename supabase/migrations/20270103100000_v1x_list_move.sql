-- Przeniesienie listy albo projektu do innej przestrzeni (v1.x).
--
-- Samo przeniesienie działało od PoC-1: klient zmienia `lists.scope_id`, `cascade_list` przepisuje zakres
-- zadań, a `cascade_task` — ich wierszy podrzędnych (zależności z zadaniami, które zostają w starej
-- przestrzeni, są usuwane). Brakowało sprzątania u osób, które należą tylko do przestrzeni źródłowej:
-- przyrost z niej nie zawierał już przeniesionych wierszy, więc lista i zadania zostawały u nich na
-- urządzeniu na zawsze (to samo przy przeniesieniu pojedynczego zadania).
--
--   * `scope_departures` — nagrobek w przestrzeni źródłowej (lista albo zadanie główne przeniesione na
--     listę w innej przestrzeni; podzadania i zadania przeniesione razem z listą obejmuje nagrobek
--     rodzica / listy). Wersja = nowy `sync_version` przestrzeni źródłowej.
--   * `pull_changes` wysyła go w przyroście jako `_gone` (`{table, id}`) tylko temu, kto wiersza już nie
--     widzi (żadna jego przestrzeń nie zawiera listy albo lista jest dla niego ukryta). Klient usuwa
--     listę z zadaniami (`purge`) — rozumieją to także starsze wersje aplikacji.

create table public.scope_departures (
  scope_id uuid not null references public.sync_scopes (id) on delete cascade,
  tbl text not null check (tbl in ('lists', 'tasks')),
  row_id uuid not null,
  row_version bigint not null,
  departed_at timestamptz not null default now(),
  primary key (scope_id, tbl, row_id)
);
create index scope_departures_sync on public.scope_departures (scope_id, row_version);

alter table public.scope_departures enable row level security;
revoke all on public.scope_departures from anon, authenticated;
grant select, insert, update, delete on public.scope_departures to service_role;

-- Bez `update of scope_id`: zakres zadania zmienia `derive_task` (zapis ustawia tylko `list_id`).
create function public.note_scope_departure() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  version bigint;
begin
  if new.scope_id is not distinct from old.scope_id then
    return null;
  end if;
  -- Zadanie przeniesione razem z listą albo z rodzicem: wystarczy nagrobek listy / rodzica.
  -- Osobne `if`: `lists` nie ma `list_id` (wyrażenie z `and` liczy obie strony).
  if tg_table_name = 'tasks' then
    if new.list_id is not distinct from old.list_id or new.parent_id is not null then
      return null;
    end if;
  end if;
  update public.sync_scopes set sync_version = sync_version + 1 where id = old.scope_id
  returning sync_version into version;
  if version is not null then
    insert into public.scope_departures (scope_id, tbl, row_id, row_version) values (old.scope_id, tg_table_name, new.id, version)
      on conflict (scope_id, tbl, row_id) do update set row_version = excluded.row_version, departed_at = now();
  end if;
  return null;
end $$;
create trigger z_departure after update on public.lists for each row execute function public.note_scope_departure();
create trigger z_departure after update on public.tasks for each row execute function public.note_scope_departure();

-- `pull_changes` jak w `*_v1x_inbound_api.sql`, z nagrobkami przeniesień w `_gone`.

create or replace function public.pull_changes(p_since jsonb default '{}', p_limit integer default 1000) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  since jsonb := coalesce(p_since, '{}');
  lim integer := least(greatest(coalesce(p_limit, 1000), 1), 5000);
  hidden uuid[] := public.hidden_lists();
  scopes jsonb;
  tables jsonb := '{}';
  page_sql text;
  page record;
  more boolean;
  t text;
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'Wymagane logowanie';
  end if;

  -- Wyrażenie „listy wiersza” per tabela (jak `row_lists`, ale w zapytaniu zbiorczym).
  with lists_of as (
    select s.tbl_name, case
             when s.tbl_name = 'lists' then 'array[r.id]'
             when s.tbl_name = 'tasks' then 'array[r.list_id]'
             when s.tbl_name = 'task_dependencies' then 'array(select x.list_id from public.tasks x where x.id in (r.predecessor_id, r.successor_id))'
             when exists (select 1 from information_schema.columns c
                           where c.table_schema = 'public' and c.table_name = s.tbl_name and c.column_name = 'task_id')
               then 'array(select x.list_id from public.tasks x where x.id = r.task_id)'
           end as expr
      from unnest(public.synced_tables()) as s(tbl_name)
  )
  select string_agg(
           format(
             'select %1$L as tbl, r.scope_id, r.row_version, to_jsonb(r) as data
                from public.%1$I r
                join public.scope_members m on m.scope_id = r.scope_id and m.user_id = auth.uid()
               where r.row_version > coalesce(($1 ->> r.scope_id::text)::bigint, 0)
                 and (coalesce(($1 ->> r.scope_id::text)::bigint, 0) > 0 or r.deleted_at is null)%2$s',
             l.tbl_name,
             case when l.expr is null then '' else format(' and (cardinality($3) = 0 or not (%s && $3))', l.expr) end)
           || case when l.expr is null then '' else format(
             '
              union all
              select ''_gone'', r.scope_id, r.row_version, jsonb_build_object(''table'', %1$L, ''id'', r.id)
                from public.%1$I r
                join public.scope_members m on m.scope_id = r.scope_id and m.user_id = auth.uid()
               where cardinality($3) > 0
                 and r.row_version > coalesce(($1 ->> r.scope_id::text)::bigint, 0)
                 and coalesce(($1 ->> r.scope_id::text)::bigint, 0) > 0
                 and %2$s && $3', l.tbl_name, l.expr) end,
           ' union all ')
    into page_sql
    from lists_of l;

  -- Integracje (zakres osobisty = `user_id`): tylko kolumny widoczne dla klienta, nagrobki tylko przyrostowo.
  page_sql := page_sql || $q$
    union all
    select 'calendar_accounts', r.user_id, r.row_version,
           jsonb_build_object('id', r.id, 'scope_id', r.user_id, 'provider', r.provider, 'label', r.label, 'status', r.status,
                              'last_synced_at', r.last_synced_at, 'last_error', r.last_error, 'created_at', r.created_at,
                              'updated_at', r.updated_at, 'row_version', r.row_version, 'deleted_at', null)
      from public.calendar_accounts r
     where r.user_id = auth.uid() and r.row_version > coalesce(($1 ->> r.user_id::text)::bigint, 0)
    union all
    select 'calendars', r.user_id, r.row_version,
           jsonb_build_object('id', r.id, 'scope_id', r.user_id, 'account_id', r.account_id, 'name', r.name, 'color', r.color,
                              'visible', r.visible, 'is_task_target', r.is_task_target, 'last_synced_at', r.last_synced_at,
                              'created_at', r.created_at, 'updated_at', r.updated_at, 'row_version', r.row_version, 'deleted_at', null)
      from public.calendars r
     where r.user_id = auth.uid() and r.row_version > coalesce(($1 ->> r.user_id::text)::bigint, 0)
    union all
    select 'calendar_events', r.user_id, r.row_version, (to_jsonb(r) - 'user_id' - 'etag') || jsonb_build_object('scope_id', r.user_id)
      from public.calendar_events r
     where r.user_id = auth.uid() and r.row_version > coalesce(($1 ->> r.user_id::text)::bigint, 0)
       and (coalesce(($1 ->> r.user_id::text)::bigint, 0) > 0 or r.deleted_at is null)
    union all
    select x.tbl, x.user_id, x.row_version,
           jsonb_build_object('id', x.id, 'scope_id', x.user_id, 'row_version', x.row_version, 'deleted_at', x.deleted_at)
      from public.integration_tombstones x
     where x.user_id = auth.uid() and x.row_version > coalesce(($1 ->> x.user_id::text)::bigint, 0)
       and coalesce(($1 ->> x.user_id::text)::bigint, 0) > 0
    union all
    select 'scope_collaborators', r.scope_id, r.row_version,
           jsonb_build_object('id', r.id, 'scope_id', r.scope_id, 'collaborator_id', r.collaborator_id, 'name', r.name,
                              'acronym', r.acronym, 'color', r.color, 'user_id', r.user_id, 'archived_at', r.archived_at, 'created_at', r.created_at,
                              'updated_at', r.updated_at, 'row_version', r.row_version, 'deleted_at', r.deleted_at)
      from public.scope_collaborators r
      join public.scope_members m on m.scope_id = r.scope_id and m.user_id = auth.uid()
     where r.row_version > coalesce(($1 ->> r.scope_id::text)::bigint, 0)
       and (coalesce(($1 ->> r.scope_id::text)::bigint, 0) > 0 or r.deleted_at is null)
    union all
    select 'scope_tags', r.scope_id, r.row_version,
           jsonb_build_object('id', r.id, 'scope_id', r.scope_id, 'tag_id', r.tag_id, 'name', r.name, 'color', r.color,
                              'created_at', r.created_at, 'updated_at', r.updated_at, 'row_version', r.row_version,
                              'deleted_at', r.deleted_at)
      from public.scope_tags r
      join public.scope_members m on m.scope_id = r.scope_id and m.user_id = auth.uid()
     where r.row_version > coalesce(($1 ->> r.scope_id::text)::bigint, 0)
       and (coalesce(($1 ->> r.scope_id::text)::bigint, 0) > 0 or r.deleted_at is null)
    union all
    select 'plugin_connections', r.user_id, r.row_version,
           jsonb_build_object('id', r.id, 'scope_id', r.user_id, 'plugin', r.plugin, 'label', r.label, 'config', r.config,
                              'status', r.status, 'last_error', r.last_error, 'last_used_at', r.last_used_at,
                              'created_at', r.created_at, 'updated_at', r.updated_at, 'row_version', r.row_version,
                              'deleted_at', r.deleted_at)
      from public.plugin_connections r
     where r.user_id = auth.uid() and r.row_version > coalesce(($1 ->> r.user_id::text)::bigint, 0)
       and (coalesce(($1 ->> r.user_id::text)::bigint, 0) > 0 or r.deleted_at is null)
    union all
    select 'ai_accounts', r.user_id, r.row_version,
           jsonb_build_object('id', r.id, 'scope_id', r.user_id, 'provider', r.provider, 'model', r.model, 'models', r.models,
                              'key_hint', r.key_hint, 'status', r.status, 'last_error', r.last_error,
                              'verified_at', r.verified_at, 'billing_confirmed_at', r.billing_confirmed_at,
                              'created_at', r.created_at, 'updated_at', r.updated_at, 'row_version', r.row_version,
                              'deleted_at', r.deleted_at)
      from public.ai_accounts r
     where r.user_id = auth.uid() and r.row_version > coalesce(($1 ->> r.user_id::text)::bigint, 0)
       and (coalesce(($1 ->> r.user_id::text)::bigint, 0) > 0 or r.deleted_at is null)
    union all
    select 'api_tokens', r.user_id, r.row_version,
           jsonb_build_object('id', r.id, 'scope_id', r.user_id, 'label', r.label, 'token_hint', r.token_hint, 'list_id', r.list_id,
                              'last_used_at', r.last_used_at, 'created_at', r.created_at, 'updated_at', r.updated_at,
                              'row_version', r.row_version, 'deleted_at', r.revoked_at)
      from public.api_tokens r
     where r.user_id = auth.uid() and r.row_version > coalesce(($1 ->> r.user_id::text)::bigint, 0)
       and (coalesce(($1 ->> r.user_id::text)::bigint, 0) > 0 or r.revoked_at is null)
    union all
    select '_gone', r.scope_id, r.row_version, jsonb_build_object('table', 'tasks', 'id', r.id)
      from public.purged_tasks r
      join public.scope_members m on m.scope_id = r.scope_id and m.user_id = auth.uid()
     where r.row_version > coalesce(($1 ->> r.scope_id::text)::bigint, 0)
       and coalesce(($1 ->> r.scope_id::text)::bigint, 0) > 0
    union all
    select '_gone', r.scope_id, r.row_version, jsonb_build_object('table', r.tbl, 'id', r.row_id)
      from public.scope_departures r
      join public.scope_members m on m.scope_id = r.scope_id and m.user_id = auth.uid()
     where r.row_version > coalesce(($1 ->> r.scope_id::text)::bigint, 0)
       and coalesce(($1 ->> r.scope_id::text)::bigint, 0) > 0
       and not exists (
         select 1 from public.lists x
           join public.scope_members m2 on m2.scope_id = x.scope_id and m2.user_id = auth.uid()
          where x.id = case when r.tbl = 'lists' then r.row_id else (select t.list_id from public.tasks t where t.id = r.row_id) end
            and not (x.id = any($3)))$q$;

  -- Jedna strona o `lim + 1` wierszach: nadmiarowy mówi tylko, że jest dalszy ciąg.
  execute format(
    'with page as (
       select u.*, row_number() over (order by u.scope_id, u.row_version) as rn
         from (%s) u
        order by u.scope_id, u.row_version
        limit $2 + 1)
     select (select count(*) from page) > $2 as more,
            (select coalesce(jsonb_object_agg(tbl, rows), ''{}'')
               from (select tbl, jsonb_agg(data order by rn) as rows from page where rn <= $2 group by tbl) x) as tables,
            (select scope_id from page where rn = $2) as last_scope,
            (select row_version from page where rn = $2) as last_version', page_sql)
    into page using since, lim, hidden;
  more := page.more;
  foreach t in array public.synced_tables() || public.pulled_readonly_tables() || array['_gone'] loop
    tables := tables || jsonb_build_object(t, coalesce(page.tables -> t, '[]'::jsonb));
  end loop;

  -- Bez `more` każdy zakres przyszedł w całości. Z `more`: zakresy przed ostatnim — w całości,
  -- ostatni — do kursora, dalsze — bez zmian.
  select coalesce(jsonb_object_agg(s.id, jsonb_build_object(
           'kind', s.kind,
           'role', m.role,
           'hidden', (select coalesce(jsonb_agg(l.id order by l.id), '[]') from public.lists l
                       where l.scope_id = s.id and l.id = any(hidden)),
           'members', (select count(*) from public.scope_members x where x.scope_id = s.id),
           'version', case
             when not more or s.id < page.last_scope then s.sync_version
             when s.id = page.last_scope then page.last_version
             else coalesce((since ->> s.id::text)::bigint, 0)
           end)), '{}')
    into scopes
    from public.sync_scopes s
    join public.scope_members m on m.scope_id = s.id and m.user_id = auth.uid();

  return jsonb_build_object('scopes', scopes, 'tables', tables, 'more', more, 'serverHlc', public.server_hlc());
end $$;

