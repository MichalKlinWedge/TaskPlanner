-- Dokumenty projektu (M23, D1): „Przenieś do dokumentów projektu” przy załączniku — wersja dokumentu
-- wskazuje plik załącznika bez kopiowania (R15), więc:
--   * nowa wersja-plik może mieć tylko własną ścieżkę `{uid}/docs/{document_id}/…` albo ścieżkę
--     załącznika, który wstawiający dziś widzi (inaczej znana ścieżka cudzego pliku dawałaby dostęp
--     przez `can_read_document`);
--   * usunięcie zadania na stałe nie kasuje pliku, na który wskazuje wersja dokumentu
--     (`purged_files` go pomija, `can_purge_file` odmawia).

create or replace function public.derive_document_version() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  found boolean;
  doc_scope uuid;
  doc_list uuid;
  me uuid := auth.uid();
begin
  if tg_op = 'UPDATE'
     and (new.document_id, new.storage_path, new.url, new.name, new.mime, new.size_bytes, new.sha256, new.uploaded_at)
         is distinct from (old.document_id, old.storage_path, old.url, old.name, old.mime, old.size_bytes, old.sha256, old.uploaded_at) then
    raise exception using errcode = 'TP005', message = 'Wersja dokumentu jest niezmienna';
  end if;
  -- Ścieżka pliku: własna wysyłka albo widoczny załącznik (powtórzony zapis istniejącej wersji — bez sprawdzania).
  if tg_op = 'INSERT' and me is not null and new.storage_path is not null
     and new.storage_path not like me::text || '/docs/' || new.document_id::text || '/%'
     and not public.can_read_attachment(new.storage_path)
     and not exists (select 1 from public.document_versions v where v.id = new.id and v.storage_path = new.storage_path) then
    raise exception using errcode = 'TP003', message = 'Brak dostępu do pliku wersji';
  end if;
  select true, d.scope_id, d.list_id into found, doc_scope, doc_list from public.documents d where d.id = new.document_id;
  if found is null then
    raise exception using errcode = '23503', message = 'Brak dokumentu';
  end if;
  new.scope_id := doc_scope;
  new.list_id := doc_list;
  return new;
end $$;

create function public.keep_document_files() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.document_versions v where v.storage_path = new.path) then
    return null;
  end if;
  return new;
end $$;
revoke execute on function public.keep_document_files() from public, anon, authenticated;
create trigger keep_document_files before insert on public.purged_files for each row execute function public.keep_document_files();

create or replace function public.can_purge_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.purged_files p where p.path = p_name and p.purged_by = auth.uid())
     and not exists (select 1 from public.attachments a where a.storage_path = p_name)
     and not exists (select 1 from public.document_versions v where v.storage_path = p_name)
$$;
