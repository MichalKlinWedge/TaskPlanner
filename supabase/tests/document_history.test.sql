-- v1.x: dokumenty projektu, etap D3 (SPECYFIKACJA M23) — historia dokumentu w `activity_log` (pola, opis jako
-- „zmieniony”, wersje), widoczność historii dla gości (ukryty projekt) i niezmienne nagłówki maila (TP005).
-- Uruchomienie: npm run test:db
begin;
create extension if not exists pgtap with schema extensions;
select plan(14);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000f1', 'wlasciciel-hist@test.local'),
  ('00000000-0000-4000-8000-0000000000f2', 'gosc-hist@test.local');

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
create function pg_temp.log(p_doc uuid, p_change jsonb) returns boolean language sql as $$
  select exists (select 1 from public.activity_log where row_id = p_doc and changes @> p_change)
$$;

\set O '''00000000-0000-4000-8000-0000000000f1'''
\set G '''00000000-0000-4000-8000-0000000000f2'''
\set W '''ff000000-0000-4000-8000-000000000001'''
\set P '''ff100000-0000-4000-8000-000000000001'''
\set PH '''ff100000-0000-4000-8000-000000000002'''
\set RP '''ff200000-0000-4000-8000-000000000001'''
\set RH '''ff200000-0000-4000-8000-000000000002'''
\set D '''ff300000-0000-4000-8000-000000000001'''
\set DH '''ff300000-0000-4000-8000-000000000002'''
\set M '''ff300000-0000-4000-8000-000000000003'''
\set V '''ff400000-0000-4000-8000-000000000001'''

select pg_temp.login(:O);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('workspaces', :W, '{"name":"Historia"}'),
  pg_temp.op('lists', :P, jsonb_build_object('scope_id', :W, 'kind', 'project', 'name', 'Budowa')),
  pg_temp.op('lists', :PH, jsonb_build_object('scope_id', :W, 'kind', 'project', 'name', 'Tajny', 'guest_access', 'hidden')),
  pg_temp.op('doc_folders', :RP, jsonb_build_object('root_list_id', :P, 'sort_key', 'n')),
  pg_temp.op('doc_folders', :RH, jsonb_build_object('root_list_id', :PH, 'sort_key', 'n')),
  pg_temp.op('documents', :D, jsonb_build_object('folder_id', :RP, 'kind', 'file', 'title', 'Umowa', 'status', 'draft', 'sort_key', 'n')),
  pg_temp.op('documents', :DH, jsonb_build_object('folder_id', :RH, 'kind', 'file', 'title', 'Tajna umowa', 'status', 'draft', 'sort_key', 'n')),
  pg_temp.op('documents', :M, jsonb_build_object('folder_id', :RP, 'kind', 'email', 'title', 'Odbiór', 'status', 'ready', 'sort_key', 'n',
    'email', jsonb_build_object('from', 'Anna <anna@example.com>', 'to', '[]'::jsonb, 'cc', '[]'::jsonb, 'date', null, 'subject', 'Odbiór',
                                'messageId', 'm1@x', 'inReplyTo', null, 'references', '[]'::jsonb),
    'relations', jsonb_build_array(jsonb_build_object('kind', 'reply_to', 'id', gen_random_uuid()))))
))), null, 'projekty (jeden ukryty dla gości), dokumenty i mail');

-- ── Wpisy ────────────────────────────────────────────────────────────────────────────────────
select ok(pg_temp.log(:D, '{"title": "Umowa", "status": "draft", "kind": "file"}'), 'utworzenie dokumentu: wypełnione pola');
select ok(not exists (select 1 from public.activity_log where row_id = :D and changes ? 'number'), 'puste pola nowego dokumentu pominięte');

select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('documents', :D, '{"status": "review", "description_md": "Tajny opis"}'),
  pg_temp.op('document_versions', :V, jsonb_build_object('document_id', :D, 'url', 'https://example.com/umowa', 'name', 'umowa',
                                                         'uploaded_at', '2026-12-01T10:00:00Z'))))), null, 'zmiana statusu, opis i wersja');
select ok(pg_temp.log(:D, '{"status": "review", "description_md": true}'), 'opis w historii tylko jako „zmieniony”');
select ok(not exists (select 1 from public.activity_log where changes::text like '%Tajny opis%'), 'treść opisu nie trafia do historii');
select ok(pg_temp.log(:D, jsonb_build_object('version_added', jsonb_build_object('id', :V, 'name', 'umowa'))), 'nowa wersja');

select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('document_versions', :V, '{"deleted_at": "2026-12-01T11:00:00Z"}')))), null, 'wersja do kosza');
select ok(pg_temp.log(:D, '{"version_removed": {"name": "umowa"}}'), 'usunięta wersja');
select is((select count(*)::int from public.activity_log where row_id = :D and changes ? 'version_added'), 1,
  'zmiana notatki / usunięcie nie dopisuje „nowej wersji”');

-- ── Mail ─────────────────────────────────────────────────────────────────────────────────────
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('documents', :M, jsonb_build_object('email', (select email || '{"subject": "Zmieniony"}' from public.documents where id = :M)))))),
  'TP005', 'nagłówki maila są niezmienne');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('documents', :M, jsonb_build_object('email', (select email from public.documents where id = :M), 'title', 'Odbiór robót'))))),
  null, 'ponowny zapis tych samych nagłówków przechodzi');

-- ── Goście ───────────────────────────────────────────────────────────────────────────────────
reset role;
insert into public.scope_members (scope_id, user_id, role) values (:W, :G, 'editor');
select pg_temp.login(:G);
select ok((select count(*) from public.activity_log where row_id = :D) > 0, 'gość widzi historię dokumentu z projektu z dostępem');
select is((select count(*)::int from public.activity_log where row_id = :DH), 0, 'gość nie widzi historii dokumentu z ukrytego projektu');

select * from finish();
rollback;
