-- v1.x: dokumenty projektu, etap D1 (SPECYFIKACJA M23) — foldery, dokumenty, wersje: pola wyliczane,
-- reguły drzewa, niezmienne wersje, dostęp gości (`list_access`), `_gone`, kosz i przeniesienie projektu,
-- reguły plików w Storage.
-- Uruchomienie: npm run test:db
begin;
create extension if not exists pgtap with schema extensions;
select plan(40);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000d1', 'wlasciciel-dok@test.local'),
  ('00000000-0000-4000-8000-0000000000d2', 'edytor-dok@test.local'),
  ('00000000-0000-4000-8000-0000000000d3', 'podglad-dok@test.local');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('role', 'authenticated', true),
         set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;
create function pg_temp.h() returns text language sql as $$
  select lpad((floor(extract(epoch from clock_timestamp()) * 1000))::bigint::text, 15, '0') || ':00000:dev'
$$;
create function pg_temp.op(p_table text, p_id uuid, p_set jsonb) returns jsonb language sql as $$
  select jsonb_build_object('op', gen_random_uuid(), 'table', p_table, 'id', p_id, 'set', p_set, 'hlc', pg_temp.h())
$$;
create function pg_temp.codes(p_result jsonb) returns text language sql as $$
  select string_agg(r ->> 'code', ',') from jsonb_array_elements(p_result -> 'rejected') r
$$;
create function pg_temp.ids(p_pull jsonb, p_table text) returns text language sql as $$
  select coalesce(string_agg(r ->> 'id', ',' order by r ->> 'id'), '') from jsonb_array_elements(p_pull -> 'tables' -> p_table) r
$$;
create function pg_temp.doc(p_folder uuid, p_title text) returns jsonb language sql as $$
  select jsonb_build_object('folder_id', p_folder, 'kind', 'file', 'title', p_title, 'status', 'draft', 'sort_key', 'n')
$$;
create function pg_temp.ver(p_doc uuid, p_path text) returns jsonb language sql as $$
  select jsonb_build_object('document_id', p_doc, 'storage_path', p_path, 'name', 'plik.pdf', 'mime', 'application/pdf',
                            'size_bytes', 10, 'uploaded_at', '2026-12-01T10:00:00Z')
$$;
create temp table pulls (name text primary key, value jsonb);
grant all on pulls to authenticated;

\set O '''00000000-0000-4000-8000-0000000000d1'''
\set E '''00000000-0000-4000-8000-0000000000d2'''
\set V '''00000000-0000-4000-8000-0000000000d3'''
\set W '''fd000000-0000-4000-8000-000000000001'''
\set W2 '''fd000000-0000-4000-8000-000000000002'''
\set IN '''fd100000-0000-4000-8000-000000000000'''
\set P '''fd100000-0000-4000-8000-00000000000e'''
\set PV '''fd100000-0000-4000-8000-00000000000a'''
\set PH '''fd100000-0000-4000-8000-00000000000b'''
\set RP '''fd200000-0000-4000-8000-00000000000e'''
\set RV '''fd200000-0000-4000-8000-00000000000a'''
\set RH '''fd200000-0000-4000-8000-00000000000b'''
\set S '''fd200000-0000-4000-8000-0000000000e1'''
\set F '''fd200000-0000-4000-8000-0000000000f1'''
\set DP '''fd300000-0000-4000-8000-00000000000e'''
\set DV '''fd300000-0000-4000-8000-00000000000a'''
\set DH '''fd300000-0000-4000-8000-00000000000b'''
\set DF '''fd300000-0000-4000-8000-0000000000f1'''
\set VP '''fd400000-0000-4000-8000-00000000000e'''
\set VH '''fd400000-0000-4000-8000-00000000000b'''
\set T '''fd500000-0000-4000-8000-00000000000e'''
\set AT '''fd600000-0000-4000-8000-00000000000e'''
\set VA '''fd400000-0000-4000-8000-0000000000a1'''
\set APATH '''00000000-0000-4000-8000-0000000000d1/fd500000-0000-4000-8000-00000000000e/a1-skan.pdf'''

select pg_temp.login(:O);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('workspaces', :W, '{"name":"Dokumenty"}'),
  pg_temp.op('workspaces', :W2, '{"name":"Druga"}'),
  pg_temp.op('lists', :IN, jsonb_build_object('scope_id', :W, 'kind', 'inbox', 'name', 'Inbox')),
  pg_temp.op('lists', :P, jsonb_build_object('scope_id', :W, 'kind', 'project', 'name', 'Budowa')),
  pg_temp.op('lists', :PV, jsonb_build_object('scope_id', :W, 'kind', 'project', 'name', 'Podgląd', 'guest_access', 'view')),
  pg_temp.op('lists', :PH, jsonb_build_object('scope_id', :W, 'kind', 'project', 'name', 'Ukryty', 'guest_access', 'hidden')),
  pg_temp.op('doc_folders', :RP, jsonb_build_object('root_list_id', :P, 'sort_key', 'n')),
  pg_temp.op('doc_folders', :RV, jsonb_build_object('root_list_id', :PV, 'sort_key', 'n')),
  pg_temp.op('doc_folders', :RH, jsonb_build_object('root_list_id', :PH, 'sort_key', 'n')),
  pg_temp.op('doc_folders', :S, jsonb_build_object('parent_id', :RP, 'name', 'Umowy', 'sort_key', 'n')),
  pg_temp.op('doc_folders', :F, jsonb_build_object('scope_id', :W, 'name', 'Wzory', 'sort_key', 'n')),
  pg_temp.op('documents', :DP, pg_temp.doc(:S, 'Umowa')),
  pg_temp.op('documents', :DV, pg_temp.doc(:RV, 'Protokół')),
  pg_temp.op('documents', :DH, pg_temp.doc(:RH, 'Tajne')),
  pg_temp.op('documents', :DF, pg_temp.doc(:F, 'Wzór umowy')),
  pg_temp.op('document_versions', :VP, pg_temp.ver(:DP, '00000000-0000-4000-8000-0000000000d1/docs/fd300000-0000-4000-8000-00000000000e/v1-plik.pdf')),
  pg_temp.op('document_versions', :VH, pg_temp.ver(:DH, '00000000-0000-4000-8000-0000000000d1/docs/fd300000-0000-4000-8000-00000000000b/v1-plik.pdf')),
  pg_temp.op('tasks', :T, jsonb_build_object('list_id', :P, 'title', 'Skan', 'status', 'todo', 'sort_key', 'n')),
  pg_temp.op('attachments', :AT, jsonb_build_object('task_id', :T, 'kind', 'file', 'name', 'skan.pdf', 'storage_path', :APATH, 'mime', 'application/pdf', 'size_bytes', 10))
))), null, 'właściciel zakłada foldery projektów, folder przestrzeni, dokumenty i wersje');

-- ── Pola wyliczane ───────────────────────────────────────────────────────────────────────────
select results_eq(
  $$ select id::text, scope_id::text, list_id::text, name from public.doc_folders
      where id in ('fd200000-0000-4000-8000-00000000000e', 'fd200000-0000-4000-8000-0000000000e1', 'fd200000-0000-4000-8000-0000000000f1') order by id $$,
  $$ values ('fd200000-0000-4000-8000-00000000000e', 'fd000000-0000-4000-8000-000000000001', 'fd100000-0000-4000-8000-00000000000e', null::text),
            ('fd200000-0000-4000-8000-0000000000e1', 'fd000000-0000-4000-8000-000000000001', 'fd100000-0000-4000-8000-00000000000e', 'Umowy'),
            ('fd200000-0000-4000-8000-0000000000f1', 'fd000000-0000-4000-8000-000000000001', null, 'Wzory') $$,
  'folder główny: lista z root_list_id, bez nazwy; podfolder dziedziczy listę; folder przestrzeni bez listy');
select results_eq(
  $$ select (select list_id::text from public.documents where id = 'fd300000-0000-4000-8000-00000000000e'),
            (select list_id::text from public.document_versions where id = 'fd400000-0000-4000-8000-00000000000e'),
            (select list_id::text from public.documents where id = 'fd300000-0000-4000-8000-0000000000f1') $$,
  $$ values ('fd100000-0000-4000-8000-00000000000e', 'fd100000-0000-4000-8000-00000000000e', null::text) $$,
  'dokument i wersja dostają listę folderu');

-- ── Reguły drzewa i wersji ───────────────────────────────────────────────────────────────────
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('doc_folders', gen_random_uuid(), jsonb_build_object('root_list_id', :P, 'sort_key', 'n'))))), '23505',
  'drugi folder główny tej samej listy odrzucony');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('doc_folders', gen_random_uuid(), jsonb_build_object('root_list_id', :IN, 'sort_key', 'n'))))), 'TP005',
  'Inbox nie ma folderu dokumentów');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('doc_folders', :RP, jsonb_build_object('parent_id', :F))))), 'TP005',
  'folderu głównego nie da się włożyć do innego folderu');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('doc_folders', :RP, jsonb_build_object('name', 'Inna nazwa'))))), null, 'zmiana nazwy folderu głównego przyjęta…');
select is((select name from public.doc_folders where id = :RP), null, '…ale nazwa zostaje pusta (wyświetla się nazwa listy)');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('doc_folders', :F, jsonb_build_object('parent_id', :S)),
  pg_temp.op('doc_folders', :S, jsonb_build_object('parent_id', :F))))), 'TP002',
  'folder da się przenieść do podfolderu, ale nie w pętlę');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('doc_folders', :F, jsonb_build_object('parent_id', :F))))), 'TP002', 'folder nie może być swoim rodzicem');
reset role;
update public.doc_folders set parent_id = null, scope_id = :W where id = :F;
select pg_temp.login(:O);
select is((select list_id from public.doc_folders where id = :F), null, 'folder przestrzeni bez listy po próbach');

with recursive chain (n, id) as (
  select 1, gen_random_uuid() union all select n + 1, gen_random_uuid() from chain where n < 9
)
select is(pg_temp.codes(public.push_changes((
  select jsonb_agg(pg_temp.op('doc_folders', c.id,
           case when c.n = 1 then jsonb_build_object('scope_id', 'fd000000-0000-4000-8000-000000000001', 'name', 'L1', 'sort_key', 'n')
                else jsonb_build_object('parent_id', (select p.id from chain p where p.n = c.n - 1), 'name', 'L' || c.n, 'sort_key', 'n') end)
           order by c.n)
    from chain c))), 'TP001', 'dziewiąty poziom folderów odrzucony (najwyżej 8)');
reset role;
delete from public.doc_folders where name ~ '^L[0-9]$';
select pg_temp.login(:O);

select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('document_versions', :VP, jsonb_build_object('name', 'inna.pdf'))))), 'TP005', 'plik wersji jest niezmienny');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('document_versions', :VP, jsonb_build_object('note', 'podpisana'))))), null, 'notatkę wersji można zmienić');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('documents', :DF, jsonb_build_object('list_id', :P))))), 'TP005', 'list_id dokumentu wylicza serwer, klient go nie pisze');

-- ── Goście ───────────────────────────────────────────────────────────────────────────────────
reset role;
insert into public.scope_members (scope_id, user_id, role) values (:W, :E, 'editor'), (:W, :V, 'viewer');

select pg_temp.login(:E);
insert into pulls select 'e', public.pull_changes('{}', 1000);
select is(pg_temp.ids((select value from pulls where name = 'e'), 'doc_folders'),
  'fd200000-0000-4000-8000-00000000000a,fd200000-0000-4000-8000-00000000000e,fd200000-0000-4000-8000-0000000000e1,fd200000-0000-4000-8000-0000000000f1',
  'pull edytora: bez folderu ukrytego projektu');
select is(pg_temp.ids((select value from pulls where name = 'e'), 'documents'),
  'fd300000-0000-4000-8000-00000000000a,fd300000-0000-4000-8000-00000000000e,fd300000-0000-4000-8000-0000000000f1',
  'pull edytora: bez dokumentów ukrytego projektu');
select is(pg_temp.ids((select value from pulls where name = 'e'), 'document_versions'), 'fd400000-0000-4000-8000-00000000000e',
  'pull edytora: bez wersji ukrytego projektu');
select is((select count(*)::int from public.documents where scope_id = :W), 3, 'RLS: dokumenty ukrytego projektu niewidoczne');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('documents', :DF, jsonb_build_object('title', 'Wzór umowy v2')),
  pg_temp.op('documents', :DP, jsonb_build_object('status', 'review'))))), null,
  'edytor zmienia dokument w folderze przestrzeni i w projekcie z edycją');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('documents', :DV, jsonb_build_object('title', 'Zmieniony'))))), 'TP003', 'edytor: projekt tylko do podglądu');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('documents', :DF, jsonb_build_object('folder_id', :RV))))), 'TP003', 'edytor: nie przenosi dokumentu do projektu tylko do podglądu');
select ok(public.can_upload_document('00000000-0000-4000-8000-0000000000d2/docs/fd300000-0000-4000-8000-00000000000e/v2-plik.pdf'),
  'Storage: edytor wysyła wersję dokumentu projektu z edycją do własnego folderu');
select ok(not public.can_upload_document('00000000-0000-4000-8000-0000000000d1/docs/fd300000-0000-4000-8000-00000000000e/v2-plik.pdf')
          and not public.can_upload_document('00000000-0000-4000-8000-0000000000d2/docs/fd300000-0000-4000-8000-00000000000a/v2-plik.pdf'),
  'Storage: nie do cudzego folderu i nie do projektu tylko do podglądu');
select ok(public.can_read_document('00000000-0000-4000-8000-0000000000d1/docs/fd300000-0000-4000-8000-00000000000e/v1-plik.pdf')
          and not public.can_read_document('00000000-0000-4000-8000-0000000000d1/docs/fd300000-0000-4000-8000-00000000000b/v1-plik.pdf'),
  'Storage: edytor czyta plik widocznej wersji, ale nie z ukrytego projektu');

-- „Przenieś do dokumentów projektu”: wersja wskazuje plik załącznika (bez kopii), ale nie dowolną ścieżkę.
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('document_versions', gen_random_uuid(), pg_temp.ver(:DF, '00000000-0000-4000-8000-0000000000d1/docs/fd300000-0000-4000-8000-0000000000f1/cudzy.pdf'))))), 'TP003',
  'edytor: wersja z cudzą ścieżką dokumentu odrzucona');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('document_versions', gen_random_uuid(), pg_temp.ver(:DF, '00000000-0000-4000-8000-0000000000d1/fd500000-0000-4000-8000-0000000000ff/x.pdf'))))), 'TP003',
  'edytor: wersja ze ścieżką nieznanego załącznika odrzucona');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('document_versions', :VA, pg_temp.ver(:DP, :APATH))))), null,
  'edytor: wersja wskazuje plik widocznego załącznika');
select pg_temp.login(:O);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('tasks', :T, jsonb_build_object('deleted_at', '2026-12-01T11:00:00Z'))))), null, 'zadanie z załącznikiem do kosza');
select ok(not ((public.purge_tasks(array[:T::uuid]) -> 'files') ? :APATH), 'usunięcie zadania na stałe nie oddaje pliku wersji do skasowania');
select ok(public.can_read_document(:APATH) and not public.can_purge_file(:APATH), 'plik czytelny przez wersję, Storage go nie skasuje');

select pg_temp.login(:V);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('documents', :DF, jsonb_build_object('title', 'Podgląd'))))), 'TP003', 'rola Podgląd nie zmienia dokumentów');

-- Dokument przeniesiony do ukrytego projektu znika u edytora (`_gone`).
select pg_temp.login(:O);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('documents', :DP, jsonb_build_object('folder_id', :RH))))), null, 'właściciel przenosi dokument do ukrytego projektu');
select pg_temp.login(:E);
select ok((public.pull_changes((select jsonb_build_object(:W, value -> 'scopes' -> :W ->> 'version') from pulls where name = 'e'), 1000)
           -> 'tables' -> '_gone') @> '[{"table": "documents", "id": "fd300000-0000-4000-8000-00000000000e"}, {"table": "document_versions", "id": "fd400000-0000-4000-8000-00000000000e"}]',
  'przyrost edytora: _gone dla dokumentu i jego wersji');

-- ── Kosz i przeniesienie projektu ────────────────────────────────────────────────────────────
select pg_temp.login(:O);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('documents', :DP, jsonb_build_object('folder_id', :S)),
  pg_temp.op('lists', :P, jsonb_build_object('deleted_at', '2026-12-01T12:00:00Z'))))), null, 'projekt do kosza');
select results_eq(
  $$ select (select deleted_at from public.doc_folders where id = 'fd200000-0000-4000-8000-00000000000e'),
            (select deleted_at from public.doc_folders where id = 'fd200000-0000-4000-8000-0000000000e1'),
            (select deleted_at from public.documents where id = 'fd300000-0000-4000-8000-00000000000e') $$,
  $$ values ('2026-12-01T12:00:00Z'::timestamptz, '2026-12-01T12:00:00Z'::timestamptz, '2026-12-01T12:00:00Z'::timestamptz) $$,
  'kosz projektu zabiera folder główny, podfoldery i dokumenty z tym samym deleted_at');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('lists', :P, jsonb_build_object('deleted_at', null))))), null, 'projekt z kosza');
select is((select count(*)::int from public.documents where id = :DP and deleted_at is null), 1, 'przywrócenie projektu przywraca dokumenty');

select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('lists', :P, jsonb_build_object('scope_id', :W2))))), null, 'projekt przeniesiony do innej przestrzeni');
select results_eq(
  $$ select (select scope_id::text from public.doc_folders where id = 'fd200000-0000-4000-8000-0000000000e1'),
            (select scope_id::text from public.documents where id = 'fd300000-0000-4000-8000-00000000000e'),
            (select scope_id::text from public.document_versions where id = 'fd400000-0000-4000-8000-00000000000e') $$,
  $$ values ('fd000000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000002') $$,
  'folder projektu, dokumenty i wersje przechodzą razem z projektem');

select * from finish();
rollback;
