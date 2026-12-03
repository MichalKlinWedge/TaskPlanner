-- v1.x (M23): definitywne usunięcie dokumentu z kosza.
--
-- `purge_documents(ids)` usuwa z bazy dokumenty leżące w koszu razem z ich wersjami, powiązaniami
-- z zadaniami i historią zmian. Wymaga prawa zapisu (pod folderem projektu `list_access` = `edit`,
-- poza nim rola `owner` / `editor`); dokument, którego nie ma już w koszu (przywrócony na innym
-- urządzeniu), odrzuca całe wywołanie (TP007) — dlatego operacja idzie wprost do serwera, nie przez outbox.
-- Relacje innych dokumentów wskazujące usunięty zostają (wyświetlają się jako „niedostępny”).
--
--   * Nagrobki: wiersze `scope_departures` (`documents`, `document_versions`, `task_documents`) —
--     `pull_changes` z `*_v1x_documents.sql` wysyła je jako `_gone` każdemu członkowi (wiersza już nie ma,
--     więc nikt go „nie widzi”), a silnik usuwa lokalną kopię. Bez nowej wersji `pull_changes`.
--     Wiersz wczytany z kopii zapasowej pod tym samym id usuwa nagrobek.
--   * Pliki wersji: do `purged_files` (kasuje je klient przez Storage, polityka `attachments_purge`),
--     bez plików, na które wskazuje jeszcze załącznik albo inna wersja (`keep_document_files`).
-- Migracja addytywna: nowa funkcja i trigger, szerszy `check` w `scope_departures`.

alter table public.scope_departures drop constraint scope_departures_tbl_check;
alter table public.scope_departures add constraint scope_departures_tbl_check
  check (tbl in ('lists', 'tasks', 'documents', 'document_versions', 'task_documents'));

-- Wiersz wczytany z kopii zapasowej pod tym samym id: nagrobek już nie obowiązuje.
create function public.clear_purged_document() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.scope_departures where tbl = tg_table_name and row_id = new.id;
  return null;
end $$;
revoke execute on function public.clear_purged_document() from public, anon, authenticated;
create trigger z_clear_purged after insert on public.documents for each row execute function public.clear_purged_document();
create trigger z_clear_purged after insert on public.document_versions for each row execute function public.clear_purged_document();
create trigger z_clear_purged after insert on public.task_documents for each row execute function public.clear_purged_document();

create function public.purge_documents(p_ids uuid[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  ids uuid[];
  files text[];
  r record;
  version bigint;
begin
  if me is null then
    raise exception using errcode = '42501', message = 'Wymagane logowanie';
  end if;
  if coalesce(cardinality(p_ids), 0) = 0 or cardinality(p_ids) > 500 then
    raise exception using errcode = '22023', message = 'Niepoprawna liczba dokumentów';
  end if;

  -- Blokada: równoległe przywrócenie czeka i potem dostaje odmowę. Nieznane id (już usunięte) — pomijane.
  perform 1 from public.documents d where d.id = any(p_ids) order by d.id for update;
  select coalesce(array_agg(d.id), '{}') into ids from public.documents d where d.id = any(p_ids);
  if exists (
    select 1 from public.documents d
     where d.id = any(ids)
       and case when d.list_id is not null then public.list_access(d.list_id, me) is distinct from 'edit'
                else coalesce((select m.role from public.scope_members m where m.scope_id = d.scope_id and m.user_id = me), '') not in ('owner', 'editor') end
  ) then
    raise exception using errcode = 'TP003', message = 'Brak dostępu do dokumentu';
  end if;
  if exists (select 1 from public.documents d where d.id = any(ids) and d.deleted_at is null) then
    raise exception using errcode = 'TP007', message = 'Dokument nie jest w koszu';
  end if;

  select coalesce(array_agg(distinct v.storage_path), '{}') into files
    from public.document_versions v where v.document_id = any(ids) and v.storage_path is not null;

  -- Nagrobki: dokument, jego wersje i powiązania z zadaniami (każdy wiersz w swoim zakresie).
  for r in
    select 'documents' as tbl, d.id, d.scope_id from public.documents d where d.id = any(ids)
    union all
    select 'document_versions', v.id, v.scope_id from public.document_versions v where v.document_id = any(ids)
    union all
    select 'task_documents', l.id, l.scope_id from public.task_documents l where l.document_id = any(ids)
    order by 3, 1, 2
  loop
    update public.sync_scopes set sync_version = sync_version + 1 where id = r.scope_id returning sync_version into version;
    insert into public.scope_departures (scope_id, tbl, row_id, row_version) values (r.scope_id, r.tbl, r.id, version)
      on conflict (scope_id, tbl, row_id) do update set row_version = excluded.row_version, departed_at = now();
  end loop;

  delete from public.task_documents where document_id = any(ids);
  -- Bieżąca wersja wskazuje wersję — najpierw odpięcie, potem wersje i dokument (historia na końcu,
  -- bo samo odpięcie też się w niej zapisuje).
  update public.documents set current_version_id = null where id = any(ids) and current_version_id is not null;
  delete from public.document_versions where document_id = any(ids);
  delete from public.activity_log where row_id = any(ids);
  delete from public.documents where id = any(ids);

  insert into public.purged_files (path, purged_by)
  select f, me from unnest(files) f
   where not exists (select 1 from public.attachments a where a.storage_path = f)
     and not exists (select 1 from public.document_versions v where v.storage_path = f)
  on conflict (path) do update set purged_by = excluded.purged_by, purged_at = now();
  delete from public.purged_files p
   where p.purged_by = me
     and not exists (select 1 from storage.objects o where o.bucket_id = 'attachments' and o.name = p.path);

  return jsonb_build_object(
    'purged', to_jsonb(ids),
    'files', (select coalesce(jsonb_agg(p.path order by p.path), '[]') from public.purged_files p where p.purged_by = me));
end $$;

revoke execute on function public.purge_documents(uuid[]) from public, anon;
grant execute on function public.purge_documents(uuid[]) to authenticated;
