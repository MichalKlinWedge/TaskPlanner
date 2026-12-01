-- Dokumenty projektu, etap D3 (SPECYFIKACJA M23, D23): historia dokumentu i maile.
-- Migracja addytywna (w chmurze są prawdziwe dane).
--
--   * `activity_log` dostaje wiersze dokumentów (`row_id` = dokument): zmienione pola `documents`
--     (opis tylko jako „zmieniony”) oraz dodane / usunięte wersje (`version_added`, `version_removed`,
--     `version_restored` z nazwą pliku). Odczyt: dokument z ukrytego projektu gościa — niewidoczny
--     (`document_visible`, jak `task_visible` dla zadań).
--   * Nagłówki maila (`documents.email`) są niezmienne po zapisie (TP005) — ten sam mail zaimportowany
--     ponownie zapisuje te same wartości, więc przechodzi.

create function public.document_visible(p_document uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_document is null or coalesce((select public.list_visible(d.list_id) from public.documents d where d.id = p_document), true)
$$;
revoke execute on function public.document_visible(uuid) from public, anon;
grant execute on function public.document_visible(uuid) to authenticated, service_role;

drop policy activity_log_select on public.activity_log;
create policy activity_log_select on public.activity_log for select to authenticated
  using (public.has_scope_access(scope_id)
         and case when table_name in ('documents', 'document_versions') then public.document_visible(row_id)
                  else public.task_visible(row_id) end);

-- ── Nagłówki maila ───────────────────────────────────────────────────────────────────────────

create or replace function public.derive_document() returns trigger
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
  if tg_op = 'UPDATE' and old.email is not null and new.email is distinct from old.email then
    raise exception using errcode = 'TP005', message = 'Nagłówki maila są niezmienne';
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

-- ── Historia dokumentu ───────────────────────────────────────────────────────────────────────

create function public.log_document() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  changes jsonb;
  node text;
begin
  select coalesce(jsonb_object_agg(n.key, case when n.key = 'description_md' and n.value <> 'null' then to_jsonb(true) else n.value end), '{}')
    into changes
    from jsonb_each(to_jsonb(new)) n
   where n.key in ('kind', 'title', 'number', 'status', 'folder_id', 'owner_id', 'due_date', 'valid_until', 'description_md',
                   'relations', 'current_version_id', 'deleted_at')
     and (case when tg_op = 'INSERT' then n.value <> 'null' else n.value is distinct from to_jsonb(old) -> n.key end);
  if changes = '{}' then
    return null;
  end if;
  select split_part(max(c.value #>> '{}'), ':', 3) into node
    from jsonb_each(new.field_clock) c
   where tg_op = 'INSERT' or changes ? c.key;
  insert into public.activity_log (scope_id, table_name, row_id, changes, device_id, actor_id, source)
  values (new.scope_id, tg_table_name, new.id, changes, node, public.activity_actor(), public.activity_source());
  return null;
end $$;
create trigger log_activity after insert or update on public.documents for each row execute function public.log_document();

create function public.log_document_version() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  entry text;
begin
  entry := case when tg_op = 'INSERT' then 'version_added' when new.deleted_at is null then 'version_restored' else 'version_removed' end;
  insert into public.activity_log (scope_id, table_name, row_id, changes, device_id, actor_id, source)
  values (new.scope_id, tg_table_name, new.document_id,
          jsonb_build_object(entry, jsonb_build_object('id', new.id, 'name', new.name)),
          split_part(case when tg_op = 'UPDATE' then new.field_clock ->> 'deleted_at'
                          else (select max(c.value #>> '{}') from jsonb_each(new.field_clock) c) end, ':', 3),
          public.activity_actor(), public.activity_source());
  return null;
end $$;
create trigger log_activity_added after insert on public.document_versions
  for each row when (new.deleted_at is null) execute function public.log_document_version();
create trigger log_activity_changed after update on public.document_versions
  for each row when ((old.deleted_at is null) is distinct from (new.deleted_at is null)) execute function public.log_document_version();

revoke execute on function public.log_document(), public.log_document_version() from public, anon, authenticated;
