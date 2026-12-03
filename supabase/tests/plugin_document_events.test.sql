-- v1.x (M21 × M23, D5): zdarzenia dokumentów w kolejce integracji — tylko przy regule zdarzeniowej w przestrzeni,
-- nowy dokument / zmiana statusu / nowa wersja, reguły członków widzących dokument, kontekst bez dostępu = null.
-- Uruchomienie: npm run test:db
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000c1', 'wlasciciel-plugdoc@test.local'),
  ('00000000-0000-4000-8000-0000000000c2', 'gosc-plugdoc@test.local');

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
create function pg_temp.outbox(p_table text, p_row uuid) returns bigint language sql as $$
  select count(*) from public.plugin_outbox where table_name = p_table and row_id = p_row
$$;

\set A '''00000000-0000-4000-8000-0000000000c1'''
\set G '''00000000-0000-4000-8000-0000000000c2'''
\set W '''fc000000-0000-4000-8000-000000000001'''
\set P '''fc100000-0000-4000-8000-000000000001'''
\set R '''fc200000-0000-4000-8000-000000000001'''
\set D '''fc300000-0000-4000-8000-000000000001'''
\set D2 '''fc300000-0000-4000-8000-000000000002'''
\set C '''fc400000-0000-4000-8000-000000000001'''
\set RULE '''fc500000-0000-4000-8000-000000000001'''

insert into public.plugin_connections (id, user_id, plugin, label, config) values (:C, :A, 'webhook', 'n8n', '{"url": "https://n8n.example.com/hook"}');

select pg_temp.login(:A);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('workspaces', :W, '{"name":"Dokumenty w integracjach"}'),
  pg_temp.op('lists', :P, jsonb_build_object('scope_id', :W, 'kind', 'project', 'name', 'Budowa', 'guest_access', 'hidden')),
  pg_temp.op('doc_folders', :R, jsonb_build_object('root_list_id', :P, 'sort_key', 'n')),
  pg_temp.op('documents', :D, jsonb_build_object('folder_id', :R, 'kind', 'file', 'title', 'Bez reguły', 'status', 'draft', 'sort_key', 'n'))
))), null, 'przestrzeń, projekt ukryty dla gości, dokument');
reset role;
select is(pg_temp.outbox('documents', :D), 0::bigint, 'bez reguły zdarzeniowej — nic w kolejce');

select pg_temp.login(:A);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('plugin_rules', :RULE, jsonb_build_object('name', 'Dokumenty', 'connection_id', :C, 'enabled', true,
    'trigger', '{"kind": "event", "events": ["document.created", "document.status_changed", "document.version_added"]}'::jsonb,
    'action', '{}'::jsonb, 'options', '{}'::jsonb, 'sort_key', 'n')),
  pg_temp.op('documents', :D2, jsonb_build_object('folder_id', :R, 'kind', 'file', 'title', 'Protokół', 'status', 'draft', 'sort_key', 'n'))
))), null, 'reguła zdarzeniowa dokumentów i nowy dokument');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('documents', :D2, '{"status": "ready"}'),
  pg_temp.op('documents', :D2, '{"title": "Protokół odbioru"}'),
  pg_temp.op('document_versions', gen_random_uuid(), jsonb_build_object('document_id', :D2, 'url', 'https://example.com/p', 'name', 'skan', 'uploaded_at', now()))
))), null, 'status, sama nazwa i nowa wersja');
reset role;
select is((select array_agg(coalesce(before ->> 'status', '-') || '>' || (after ->> 'status') order by id) from public.plugin_outbox where row_id = :D2 and table_name = 'documents'),
  array['->draft', 'draft>ready'], 'kolejka: nowy dokument i zmiana statusu (sama nazwa — nic)');
select is(pg_temp.outbox('document_versions', :D2), 1::bigint, 'nowa wersja w kolejce pod id dokumentu');

insert into public.scope_members (scope_id, user_id, role) values (:W, :G, 'editor');
select is((select array_agg(id) from public.plugin_document_rules(:D2)), array[:RULE::uuid], 'reguły: właściciel (gość nie widzi ukrytego projektu)');
select ok(public.plugin_document_context(:D2, :A) ->> 'title' = 'Protokół odbioru' and public.plugin_document_context(:D2, :G) is null,
  'kontekst dla właściciela, gość bez dostępu — null');

select * from finish();
rollback;
