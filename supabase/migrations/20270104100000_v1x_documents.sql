-- Dokumenty projektu, etap D1 (SPECYFIKACJA M23, D23; PLAN_ETAPOWY.md → v1.x „Dokumenty projektu”).
-- Migracja addytywna (w chmurze są prawdziwe dane): trzy nowe tabele synchronizowane w zakresie przestrzeni.
--
--   * `doc_folders` — drzewo folderów przestrzeni. Folder główny projektu ma `root_list_id` = lista
--     (jeden na listę, id po stronie klienta = `projectFolderId(listId)`), leży na najwyższym poziomie
--     i nie ma własnej nazwy (wyświetla się nazwa listy). Pozostałe foldery mają nazwę; najwyżej
--     8 poziomów, bez cykli (TP002 / TP001).
--   * `documents` — dokument w folderze (plik, link, notatka; mail w D3).
--   * `document_versions` — tylko dopisywane wersje (plik w Storage albo link); zmienia się tylko
--     `note`, `preview` i `deleted_at` (TP005).
--
-- `list_id` wszystkich trzech wylicza serwer z przodków (folder główny → jego lista, podfolder →
-- rodzic, dokument → folder, wersja → dokument; folder przestrzeni = `null`) i klient go nie wysyła.
-- Dzięki temu dostęp gości do list (`*_v1x_list_guest_access.sql`) działa bez zmian: `row_lists`,
-- RLS i `pull_changes` (pominięcie ukrytych list, `_gone`) patrzą na `list_id`, a poza folderami
-- projektów decyduje rola w przestrzeni. Kosz i przeniesienie projektu do innej przestrzeni idą
-- kaskadą: lista → folder główny → podfoldery i dokumenty → wersje.
--
-- Pliki: bucket `attachments`, ścieżka `{user_id}/docs/{document_id}/{version_id}-{nazwa}` — limit
-- miejsca na konto (`attachment_usage`) liczy je bez zmian (D23).

create table public.doc_folders (
  id uuid primary key,
  parent_id uuid references public.doc_folders (id),
  root_list_id uuid references public.lists (id),
  list_id uuid,
  name text check (name is null or length(btrim(name)) between 1 and 120),
  sort_key text not null check (sort_key ~ '^[0-9a-z]+$'),
  check (root_list_id is null or parent_id is null),
  check (root_list_id is not null or name is not null)
);

create table public.documents (
  id uuid primary key,
  folder_id uuid not null references public.doc_folders (id),
  list_id uuid,
  kind text not null check (kind in ('file', 'link', 'email', 'note')),
  title text not null check (length(btrim(title)) between 1 and 255),
  number text check (number is null or length(btrim(number)) between 1 and 60),
  status text not null check (status in ('required', 'draft', 'review', 'ready', 'obsolete')),
  owner_id uuid,
  due_date date,
  valid_until date,
  description_md text check (description_md is null or length(description_md) <= 20000),
  relations jsonb check (relations is null or (jsonb_typeof(relations) = 'array' and jsonb_array_length(relations) <= 50)),
  email jsonb check (email is null or jsonb_typeof(email) = 'object'),
  excerpt text check (excerpt is null or length(excerpt) <= 2000),
  current_version_id uuid,
  sort_key text not null check (sort_key ~ '^[0-9a-z]+$')
);

create table public.document_versions (
  id uuid primary key,
  document_id uuid not null references public.documents (id),
  list_id uuid,
  storage_path text check (storage_path is null or length(storage_path) <= 1024),
  url text check (url is null or (length(url) <= 2048 and url ~ '^https?://')),
  preview jsonb,
  name text not null check (length(btrim(name)) between 1 and 255),
  mime text check (mime is null or length(mime) <= 200),
  size_bytes bigint check (size_bytes is null or size_bytes between 0 and 26214400),
  sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  note text check (note is null or length(note) <= 2000),
  uploaded_at timestamptz not null,
  check ((storage_path is null) <> (url is null))
);

-- Kolejność = kolejność stosowania u klienta (rodzice przed dziećmi; lokalnie bez kluczy obcych).
create or replace function public.synced_tables() returns text[]
language sql immutable set search_path = '' as $$
  select array['workspaces', 'lists', 'tasks', 'tags', 'task_tags', 'task_completions', 'profiles', 'devices',
               'reminders', 'task_dependencies', 'time_entries', 'attachments', 'saved_filters', 'review_sessions',
               'collaborators', 'task_participants', 'task_comments', 'plugin_rules', 'plugin_requests',
               'project_templates', 'notifications', 'doc_folders', 'documents', 'document_versions']
$$;

do $$
declare
  t text;
begin
  foreach t in array array['doc_folders', 'documents', 'document_versions'] loop
    execute format(
      'alter table public.%I
         add column scope_id uuid not null references public.sync_scopes (id) on delete cascade,
         add column created_at timestamptz not null default now(),
         add column updated_at timestamptz not null default now(),
         add column created_by uuid,
         add column deleted_at timestamptz,
         add column row_version bigint not null default 0,
         add column field_clock jsonb not null default ''{}''', t);
    execute format('create index %I on public.%I (scope_id, row_version)', t || '_sync', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.has_scope_access(scope_id) and public.list_visible(list_id))', t || '_select', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    -- Projekt w chmurze nie nadaje ról API do tabel z migracji (wniosek z PoC-6).
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('create trigger z_stamp before insert or update on public.%I for each row execute function public.stamp_row()', t);
  end loop;
end $$;

create unique index doc_folders_root on public.doc_folders (root_list_id) where root_list_id is not null;
create index doc_folders_parent on public.doc_folders (parent_id);
create index documents_folder on public.documents (folder_id);
create index document_versions_document on public.document_versions (document_id);
create index document_versions_path on public.document_versions (storage_path) where storage_path is not null;

-- Klient pisze `scope_id` folderu przestrzeni (najwyższy poziom), nigdy `list_id` (wylicza serwer).
create or replace function public.writable_columns(p_table text) returns text[]
language sql stable set search_path = '' as $$
  select case
           when p_table = 'notifications' then array['read_at', 'deleted_at']::text[]
           else (select coalesce(array_agg(column_name::text order by ordinal_position), '{}')
                   from information_schema.columns
                  where table_schema = 'public' and table_name = p_table
                    and column_name not in ('id', 'created_at', 'updated_at', 'created_by', 'row_version', 'field_clock')
                    and not (column_name = 'list_id' and p_table in ('doc_folders', 'documents', 'document_versions'))
                    and (column_name <> 'scope_id'
                         or p_table in ('lists', 'tags', 'devices', 'saved_filters', 'review_sessions', 'collaborators', 'plugin_rules',
                                        'plugin_requests', 'project_templates', 'doc_folders')))
         end
$$;

-- ── Pola wyliczane ───────────────────────────────────────────────────────────────────────────

create function public.derive_doc_folder() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  cur uuid;
  depth int := 1;
  height int := 0;
  list_scope uuid;
  list_kind text;
  parent_scope uuid;
  parent_list uuid;
  found boolean;
begin
  if tg_op = 'UPDATE' and new.root_list_id is distinct from old.root_list_id then
    raise exception using errcode = 'TP005', message = 'Folder główny projektu nie zmienia listy';
  end if;
  if new.root_list_id is not null then
    if new.parent_id is not null then
      raise exception using errcode = 'TP005', message = 'Folder główny projektu leży na najwyższym poziomie przestrzeni';
    end if;
    select l.scope_id, l.kind into list_scope, list_kind from public.lists l where l.id = new.root_list_id;
    if list_scope is null then
      raise exception using errcode = '23503', message = 'Brak listy';
    end if;
    if list_kind = 'inbox' then
      raise exception using errcode = 'TP005', message = 'Inbox nie ma folderu dokumentów';
    end if;
    new.scope_id := list_scope;
    new.list_id := new.root_list_id;
    new.name := null;
  elsif new.parent_id is not null then
    cur := new.parent_id;
    while cur is not null loop
      if cur = new.id then
        raise exception using errcode = 'TP002', message = 'Cykl folderów';
      end if;
      depth := depth + 1;
      exit when depth > 16;
      select f.parent_id into cur from public.doc_folders f where f.id = cur;
    end loop;
    select true, f.scope_id, f.list_id into found, parent_scope, parent_list from public.doc_folders f where f.id = new.parent_id;
    if found is null then
      raise exception using errcode = '23503', message = 'Brak folderu nadrzędnego';
    end if;
    new.scope_id := parent_scope;
    new.list_id := parent_list;
  else
    new.list_id := null;
    if not exists (select 1 from public.sync_scopes s where s.id = new.scope_id and s.kind = 'workspace') then
      raise exception using errcode = 'TP004', message = 'Folder musi należeć do przestrzeni';
    end if;
  end if;
  if tg_op = 'UPDATE' then
    with recursive sub (id, h) as (
      select f.id, 1 from public.doc_folders f where f.parent_id = new.id
      union all
      select f.id, s.h + 1 from public.doc_folders f join sub s on f.parent_id = s.id where s.h < 16
    )
    select coalesce(max(h), 0) into height from sub;
  end if;
  if depth + height > 8 then
    raise exception using errcode = 'TP001', message = 'Za głęboko: najwyżej 8 poziomów folderów';
  end if;
  return new;
end $$;
create trigger a_derive before insert or update on public.doc_folders for each row execute function public.derive_doc_folder();

create function public.derive_document() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  found boolean;
  folder_scope uuid;
  folder_list uuid;
begin
  select true, f.scope_id, f.list_id into found, folder_scope, folder_list from public.doc_folders f where f.id = new.folder_id;
  if found is null then
    raise exception using errcode = '23503', message = 'Brak folderu';
  end if;
  new.scope_id := folder_scope;
  new.list_id := folder_list;
  if auth.uid() is not null and new.owner_id is not null
     and (tg_op = 'INSERT' or new.owner_id is distinct from old.owner_id or new.scope_id is distinct from old.scope_id)
     and not public.can_use_collaborator(new.owner_id, new.scope_id) then
    raise exception using errcode = 'TP003', message = 'Brak dostępu do współpracownika';
  end if;
  return new;
end $$;
create trigger a_derive before insert or update on public.documents for each row execute function public.derive_document();

create function public.derive_document_version() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  found boolean;
  doc_scope uuid;
  doc_list uuid;
begin
  if tg_op = 'UPDATE'
     and (new.document_id, new.storage_path, new.url, new.name, new.mime, new.size_bytes, new.sha256, new.uploaded_at)
         is distinct from (old.document_id, old.storage_path, old.url, old.name, old.mime, old.size_bytes, old.sha256, old.uploaded_at) then
    raise exception using errcode = 'TP005', message = 'Wersja dokumentu jest niezmienna';
  end if;
  select true, d.scope_id, d.list_id into found, doc_scope, doc_list from public.documents d where d.id = new.document_id;
  if found is null then
    raise exception using errcode = '23503', message = 'Brak dokumentu';
  end if;
  new.scope_id := doc_scope;
  new.list_id := doc_list;
  return new;
end $$;
create trigger a_derive before insert or update on public.document_versions for each row execute function public.derive_document_version();

-- ── Kaskady ──────────────────────────────────────────────────────────────────────────────────
-- Usunięcie dzieci ma ten sam `deleted_at` co rodzic, więc przywrócenie rodzica przywraca tylko to,
-- co usunęło się razem z nim (jak `cascade_task`).

create function public.cascade_list_docs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.scope_id is distinct from old.scope_id then
    -- Nowy zakres wylicza `derive_doc_folder` z listy.
    update public.doc_folders set scope_id = new.scope_id where root_list_id = new.id and scope_id is distinct from new.scope_id;
  end if;
  if new.deleted_at is not null and old.deleted_at is null then
    update public.doc_folders
       set deleted_at = new.deleted_at,
           field_clock = field_clock || jsonb_build_object('deleted_at', new.field_clock -> 'deleted_at')
     where root_list_id = new.id and deleted_at is null;
  elsif new.deleted_at is null and old.deleted_at is not null then
    update public.doc_folders
       set deleted_at = null,
           field_clock = field_clock || jsonb_build_object('deleted_at', new.field_clock -> 'deleted_at')
     where root_list_id = new.id and deleted_at = old.deleted_at;
  end if;
  return null;
end $$;
create trigger cascade_docs after update on public.lists for each row execute function public.cascade_list_docs();

create function public.cascade_doc_folder() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.scope_id is distinct from old.scope_id or new.list_id is distinct from old.list_id then
    update public.doc_folders set scope_id = new.scope_id, list_id = new.list_id
     where parent_id = new.id and (scope_id, list_id) is distinct from (new.scope_id, new.list_id);
    update public.documents set scope_id = new.scope_id, list_id = new.list_id
     where folder_id = new.id and (scope_id, list_id) is distinct from (new.scope_id, new.list_id);
  end if;
  if new.deleted_at is not null and old.deleted_at is null then
    update public.doc_folders
       set deleted_at = new.deleted_at,
           field_clock = field_clock || jsonb_build_object('deleted_at', new.field_clock -> 'deleted_at')
     where parent_id = new.id and deleted_at is null;
    update public.documents
       set deleted_at = new.deleted_at,
           field_clock = field_clock || jsonb_build_object('deleted_at', new.field_clock -> 'deleted_at')
     where folder_id = new.id and deleted_at is null;
  elsif new.deleted_at is null and old.deleted_at is not null then
    update public.doc_folders
       set deleted_at = null,
           field_clock = field_clock || jsonb_build_object('deleted_at', new.field_clock -> 'deleted_at')
     where parent_id = new.id and deleted_at = old.deleted_at;
    update public.documents
       set deleted_at = null,
           field_clock = field_clock || jsonb_build_object('deleted_at', new.field_clock -> 'deleted_at')
     where folder_id = new.id and deleted_at = old.deleted_at;
  end if;
  return null;
end $$;
create trigger cascade after update on public.doc_folders for each row execute function public.cascade_doc_folder();

create function public.cascade_document() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.scope_id is distinct from old.scope_id or new.list_id is distinct from old.list_id then
    update public.document_versions set scope_id = new.scope_id, list_id = new.list_id
     where document_id = new.id and (scope_id, list_id) is distinct from (new.scope_id, new.list_id);
  end if;
  return null;
end $$;
create trigger cascade after update on public.documents for each row execute function public.cascade_document();

-- ── Dostęp gości: listy wiersza ──────────────────────────────────────────────────────────────

-- Jak w `*_v1x_list_guest_access.sql` + tabele dokumentów (lista = wyliczony `list_id`).
create or replace function public.row_lists(p_table text, p_row jsonb) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select case
           when p_table = 'lists' then array[(p_row ->> 'id')::uuid]
           when p_table = 'tasks' then array_remove(array[(p_row ->> 'list_id')::uuid], null)
           when p_table in ('doc_folders', 'documents', 'document_versions') then array_remove(array[(p_row ->> 'list_id')::uuid], null)
           when p_table = 'task_dependencies' then array(
             select t.list_id from public.tasks t
              where t.id in ((p_row ->> 'predecessor_id')::uuid, (p_row ->> 'successor_id')::uuid))
           when p_row ->> 'task_id' is not null then array(select t.list_id from public.tasks t where t.id = (p_row ->> 'task_id')::uuid)
           else '{}'::uuid[]
         end
$$;

-- ── Pliki w Storage ──────────────────────────────────────────────────────────────────────────

-- `{uid}/docs/{document}/{plik}`: własny folder, dokument z prawem zapisu, limit miejsca konta.
create function public.can_upload_document(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  parts text[] := string_to_array(p_name, '/');
  doc uuid;
begin
  if auth.uid() is null or array_length(parts, 1) <> 4 or parts[1] <> auth.uid()::text or parts[2] <> 'docs' or coalesce(parts[4], '') = '' then
    return false;
  end if;
  begin
    doc := parts[3]::uuid;
  exception when invalid_text_representation then
    return false;
  end;
  if (public.attachment_usage()->>'used')::bigint >= public.attachment_quota_bytes() then
    return false;
  end if;
  return exists (
    select 1 from public.documents d
     where d.id = doc and d.deleted_at is null and public.can_write_scope(d.scope_id)
       and (d.list_id is null or public.list_access(d.list_id) = 'edit'));
end $$;

-- Plik wersji (także wskazany plik załącznika) czyta każdy, kto widzi wersję.
create function public.can_read_document(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.document_versions v
     where v.storage_path = p_name and public.has_scope_access(v.scope_id) and public.list_visible(v.list_id));
$$;

revoke execute on function public.can_upload_document(text), public.can_read_document(text) from anon, public;
grant execute on function public.can_upload_document(text), public.can_read_document(text) to authenticated;

create policy documents_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'attachments' and public.can_upload_document(name));
create policy documents_select on storage.objects for select to authenticated
  using (bucket_id = 'attachments' and public.can_read_document(name));

-- ── pull_changes: tabele dokumentów jak dzieci list (ukryte listy, `_gone`) ──────────────────

-- Jak w `*_v1x_list_move.sql`; w `lists_of` dochodzi `list_id` tabel dokumentów.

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
             when s.tbl_name in ('doc_folders', 'documents', 'document_versions') then 'array_remove(array[r.list_id], null)'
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
