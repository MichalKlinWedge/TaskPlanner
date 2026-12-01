-- Dokumenty projektu, etap D2 (SPECYFIKACJA M23, D23): powiązania zadań z dokumentami.
-- Migracja addytywna (w chmurze są prawdziwe dane).
--
--   * `task_documents` — wiersz łączący jak `task_tags`: id po stronie klienta = UUIDv5(zadanie, dokument,
--     rola), więc dwa urządzenia offline zakładają ten sam wiersz. Rola `requires` (zadanie wymaga dokumentu
--     w statusie co najmniej `required_status`, domyślnie „Gotowy”), `produces` (zadanie tworzy dokument)
--     albo `reference` (dotyczy). Zadanie i dokument z tej samej przestrzeni (TP004); zakres = zadania.
--   * `waived_at` = „Ukończ mimo to”: blokada ukończenia jest miękka (D23) i liczy ją klient
--     (core `documentGate`), serwer niczego nie blokuje (offline + LWW).
--
-- Dostęp jak dzieci zadania: `row_lists` / `pull_changes` / RLS patrzą na `task_id` (ogólna reguła dla
-- tabel z tą kolumną), więc ukryta lista zadania chowa też jego powiązania. Dokument z ukrytego projektu
-- nie przychodzi do gościa — klient pomija powiązania z nieznanym dokumentem.
-- Przeniesienie zadania albo dokumentu do innej przestrzeni usuwa (miękko) powiązania, które by ją
-- przekroczyły — jak zależności w `*_v1x_list_move.sql`. Historia zadania dostaje wpisy `doc_linked`,
-- `doc_unlinked`, `doc_waived`, `doc_unwaived`.

create table public.task_documents (
  id uuid primary key,
  scope_id uuid not null references public.sync_scopes (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  document_id uuid not null references public.documents (id) on delete cascade,
  role text not null check (role in ('requires', 'produces', 'reference')),
  required_status text check (required_status is null or required_status in ('draft', 'review', 'ready')),
  waived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz,
  row_version bigint not null default 0,
  field_clock jsonb not null default '{}'
);

create index task_documents_sync on public.task_documents (scope_id, row_version);
create unique index task_documents_link on public.task_documents (task_id, document_id, role);
create index task_documents_document on public.task_documents (document_id);

alter table public.task_documents enable row level security;
create policy task_documents_select on public.task_documents for select to authenticated
  using (public.has_scope_access(scope_id) and public.task_visible(task_id));
revoke all on public.task_documents from anon;
revoke insert, update, delete, truncate on public.task_documents from authenticated;
-- Projekt w chmurze nie nadaje ról API do tabel z migracji (wniosek z PoC-6).
grant select on public.task_documents to authenticated;
grant all on public.task_documents to service_role;
create trigger z_stamp before insert or update on public.task_documents for each row execute function public.stamp_row();

create or replace function public.synced_tables() returns text[]
language sql immutable set search_path = '' as $$
  select array['workspaces', 'lists', 'tasks', 'tags', 'task_tags', 'task_completions', 'profiles', 'devices',
               'reminders', 'task_dependencies', 'time_entries', 'attachments', 'saved_filters', 'review_sessions',
               'collaborators', 'task_participants', 'task_comments', 'plugin_rules', 'plugin_requests',
               'project_templates', 'notifications', 'doc_folders', 'documents', 'document_versions', 'task_documents']
$$;

-- ── Pola wyliczane ───────────────────────────────────────────────────────────────────────────

create function public.derive_task_document() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  task_scope uuid;
  task_list uuid;
  doc_scope uuid;
  doc_list uuid;
begin
  if tg_op = 'UPDATE' and (new.task_id, new.document_id, new.role) is distinct from (old.task_id, old.document_id, old.role) then
    raise exception using errcode = 'TP005', message = 'Powiązanie zadania z dokumentem jest niezmienne';
  end if;
  select t.scope_id, t.list_id into task_scope, task_list from public.tasks t where t.id = new.task_id;
  if task_scope is null then
    raise exception using errcode = '23503', message = 'Brak zadania';
  end if;
  select d.scope_id, d.list_id into doc_scope, doc_list from public.documents d where d.id = new.document_id;
  if doc_scope is null then
    raise exception using errcode = '23503', message = 'Brak dokumentu';
  end if;
  -- Usunięte powiązanie może zostać po przeniesieniu do innej przestrzeni (kaskada niżej); dokument tego
  -- samego projektu jest w innej przestrzeni tylko na chwilę, w trakcie przenoszenia projektu.
  if task_scope <> doc_scope and new.deleted_at is null and doc_list is distinct from task_list then
    raise exception using errcode = 'TP004', message = 'Zadanie i dokument z różnych przestrzeni';
  end if;
  new.scope_id := task_scope;
  if new.role = 'requires' then
    new.required_status := coalesce(new.required_status, 'ready');
  else
    new.required_status := null;
    new.waived_at := null;
  end if;
  return new;
end $$;
create trigger a_derive before insert or update on public.task_documents for each row execute function public.derive_task_document();

-- ── Przeniesienie do innej przestrzeni ───────────────────────────────────────────────────────

-- Zadanie zmienia przestrzeń: powiązania idą za nim, a te z dokumentem, który zostaje, znikają. Dokument
-- tego samego projektu przechodzi razem z nim (`cascade_docs` po `cascade` na `lists`).
create function public.cascade_task_documents() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  stamp text := public.server_hlc();
begin
  update public.task_documents l
     set deleted_at = now(), field_clock = l.field_clock || jsonb_build_object('deleted_at', stamp)
   where l.task_id = new.id and l.deleted_at is null
     and exists (select 1 from public.documents d
                  where d.id = l.document_id and d.scope_id <> new.scope_id and d.list_id is distinct from new.list_id);
  update public.task_documents set scope_id = new.scope_id where task_id = new.id and scope_id <> new.scope_id;
  return null;
end $$;
create trigger cascade_documents after update of scope_id on public.tasks
  for each row when (new.scope_id is distinct from old.scope_id) execute function public.cascade_task_documents();

-- Dokument zmienia przestrzeń (z projektem): powiązania z zadaniami, które zostają, znikają. Zadania tego
-- samego projektu przechodzą zaraz potem (`cascade_list`) — ich powiązań nie ruszamy.
create function public.cascade_document_links() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  stamp text := public.server_hlc();
begin
  update public.task_documents l
     set deleted_at = now(), field_clock = l.field_clock || jsonb_build_object('deleted_at', stamp)
   where l.document_id = new.id and l.deleted_at is null
     and exists (select 1 from public.tasks t
                  where t.id = l.task_id and t.scope_id <> new.scope_id and t.list_id is distinct from new.list_id);
  return null;
end $$;
create trigger cascade_links after update of scope_id on public.documents
  for each row when (new.scope_id is distinct from old.scope_id) execute function public.cascade_document_links();

-- ── Historia zadania ─────────────────────────────────────────────────────────────────────────

create function public.log_task_document() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  entry text;
  clock text;
begin
  if tg_op = 'INSERT' or (old.deleted_at is not null and new.deleted_at is null) then
    entry := 'doc_linked';
    clock := case when tg_op = 'INSERT' then (select max(c.value #>> '{}') from jsonb_each(new.field_clock) c) else new.field_clock ->> 'deleted_at' end;
  elsif old.deleted_at is null and new.deleted_at is not null then
    entry := 'doc_unlinked';
    clock := new.field_clock ->> 'deleted_at';
  elsif new.waived_at is distinct from old.waived_at and new.deleted_at is null then
    entry := case when new.waived_at is null then 'doc_unwaived' else 'doc_waived' end;
    clock := new.field_clock ->> 'waived_at';
  else
    return null;
  end if;
  insert into public.activity_log (scope_id, table_name, row_id, changes, device_id, actor_id, source)
  select new.scope_id, tg_table_name, new.task_id,
         jsonb_build_object(entry, jsonb_build_object('id', d.id, 'title', d.title, 'role', new.role)),
         split_part(clock, ':', 3), public.activity_actor(), public.activity_source()
    from public.documents d
   where d.id = new.document_id;
  return null;
end $$;
create trigger log_activity_added after insert on public.task_documents
  for each row when (new.deleted_at is null) execute function public.log_task_document();
create trigger log_activity_changed after update on public.task_documents
  for each row when ((old.deleted_at is null) is distinct from (new.deleted_at is null) or old.waived_at is distinct from new.waived_at)
  execute function public.log_task_document();

revoke execute on function public.derive_task_document(), public.cascade_task_documents(), public.cascade_document_links(), public.log_task_document()
  from public, anon, authenticated;
