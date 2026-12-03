-- v1.x (M23, D5): powiadomienia o dokumentach — gotowy dla czekającego zadania, zmiana statusu, nowa wersja,
-- wygasająca ważność (raz na próg), bez autora zmiany i bez przestrzeni jednej osoby.
-- Uruchomienie: npm run test:db
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000d1', 'wlasciciel-docnot@test.local'),
  ('00000000-0000-4000-8000-0000000000d2', 'edytor-docnot@test.local');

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
create function pg_temp.kinds(p_user uuid) returns text language sql as $$
  select coalesce(string_agg(kind, ',' order by kind), '') from public.notifications where user_id = p_user and deleted_at is null
$$;

\set O '''00000000-0000-4000-8000-0000000000d1'''
\set E '''00000000-0000-4000-8000-0000000000d2'''
\set W '''fd000000-0000-4000-8000-000000000001'''
\set P '''fd100000-0000-4000-8000-000000000001'''
\set T '''fd150000-0000-4000-8000-000000000001'''
\set R '''fd200000-0000-4000-8000-000000000001'''
\set D '''fd300000-0000-4000-8000-000000000001'''
\set DX '''fd300000-0000-4000-8000-000000000002'''
\set L '''fd500000-0000-4000-8000-000000000001'''

select pg_temp.login(:O);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('workspaces', :W, '{"name":"Powiadomienia dokumentów"}'),
  pg_temp.op('lists', :P, jsonb_build_object('scope_id', :W, 'kind', 'project', 'name', 'Budowa')),
  pg_temp.op('tasks', :T, jsonb_build_object('list_id', :P, 'title', 'Odbiór', 'sort_key', 'n')),
  pg_temp.op('doc_folders', :R, jsonb_build_object('root_list_id', :P, 'sort_key', 'n')),
  pg_temp.op('documents', :D, jsonb_build_object('folder_id', :R, 'kind', 'file', 'title', 'Protokół', 'status', 'required', 'sort_key', 'n')),
  pg_temp.op('documents', :DX, jsonb_build_object('folder_id', :R, 'kind', 'file', 'title', 'Polisa', 'status', 'ready', 'sort_key', 'n',
    'valid_until', (current_date + 7)::text)),
  pg_temp.op('task_documents', :L, jsonb_build_object('task_id', :T, 'document_id', :D, 'role', 'requires', 'required_status', 'ready'))
))), null, 'projekt, zadanie wymagające protokołu, polisa ważna 7 dni');

-- Przestrzeń jednej osoby: zmiana bez powiadomień.
select is(pg_temp.codes(public.push_changes(jsonb_build_array(pg_temp.op('documents', :D, '{"status":"draft"}')))), null, 'zmiana statusu bez innych członków');
reset role;
select is(pg_temp.kinds(:O), '', 'nic — w przestrzeni nikogo więcej');
insert into public.scope_members (scope_id, user_id, role) values (:W, :E, 'editor');

select pg_temp.login(:E);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(pg_temp.op('documents', :D, '{"status":"review"}')))), null, 'edytor: do akceptacji');
reset role;
select is(pg_temp.kinds(:O), 'document_status,member_joined', 'odpowiedzialny za zadanie: zmiana statusu (i dołączenie edytora)');

select pg_temp.login(:E);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('documents', :D, '{"status":"ready"}'),
  pg_temp.op('document_versions', gen_random_uuid(), jsonb_build_object('document_id', :D, 'url', 'https://example.com/p', 'name', 'skan', 'uploaded_at', now()))
))), null, 'edytor: gotowy i nowa wersja');
reset role;
select is((select task_id from public.notifications where user_id = :O and kind = 'document_ready'), :T::uuid, 'gotowy — z zadaniem, które można ukończyć');
select ok(not exists (select 1 from public.notifications where user_id = :E), 'autor zmian nic nie dostaje');

select is(public.notify_documents_expiring() + public.notify_documents_expiring(), 1, 'wygasająca polisa — raz na próg');

select * from finish();
rollback;
