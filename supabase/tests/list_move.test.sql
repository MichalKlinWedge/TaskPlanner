-- v1.x: przeniesienie listy / zadania do innej przestrzeni — kaskada i nagrobki `_gone` (`scope_departures`).
-- Uruchomienie: npm run test:db
begin;
create extension if not exists pgtap with schema extensions;
select plan(16);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000e1', 'wlasciciel-mv@test.local'),
  ('00000000-0000-4000-8000-0000000000e2', 'tylko-zrodlo-mv@test.local'),
  ('00000000-0000-4000-8000-0000000000e3', 'obie-mv@test.local');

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
create function pg_temp.since(p_pull jsonb) returns jsonb language sql as $$
  select jsonb_object_agg(key, value -> 'version') from jsonb_each(p_pull -> 'scopes')
$$;
create function pg_temp.gone(p_pull jsonb, p_table text) returns text language sql as $$
  select coalesce(string_agg(r ->> 'id', ',' order by r ->> 'id'), '') from jsonb_array_elements(p_pull -> 'tables' -> '_gone') r where r ->> 'table' = p_table
$$;
create function pg_temp.has_row(p_pull jsonb, p_table text, p_id uuid) returns boolean language sql as $$
  select exists (select 1 from jsonb_array_elements(p_pull -> 'tables' -> p_table) r where (r ->> 'id')::uuid = p_id)
$$;
create temp table pulls (name text primary key, value jsonb);
grant all on pulls to authenticated;

\set O '''00000000-0000-4000-8000-0000000000e1'''
\set S '''00000000-0000-4000-8000-0000000000e2'''
\set B '''00000000-0000-4000-8000-0000000000e3'''
\set W1 '''f9000000-0000-4000-8000-000000000001'''
\set W2 '''f9000000-0000-4000-8000-000000000002'''
\set I1 '''f9100000-0000-4000-8000-000000000001'''
\set I2 '''f9100000-0000-4000-8000-000000000002'''
\set L '''f9100000-0000-4000-8000-000000000003'''
\set A '''f9200000-0000-4000-8000-00000000000a'''
\set A1 '''f9200000-0000-4000-8000-0000000000a1'''
\set D '''f9200000-0000-4000-8000-00000000000d'''

select pg_temp.login(:O);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('workspaces', :W1, '{"name":"Źródło"}'),
  pg_temp.op('workspaces', :W2, '{"name":"Cel"}'),
  pg_temp.op('lists', :I1, jsonb_build_object('scope_id', :W1, 'kind', 'inbox', 'name', 'Inbox')),
  pg_temp.op('lists', :I2, jsonb_build_object('scope_id', :W2, 'kind', 'inbox', 'name', 'Inbox')),
  pg_temp.op('lists', :L, jsonb_build_object('scope_id', :W1, 'kind', 'project', 'name', 'Projekt')),
  pg_temp.op('tasks', :A, jsonb_build_object('list_id', :L, 'title', 'A')),
  pg_temp.op('tasks', :A1, jsonb_build_object('parent_id', :A, 'list_id', :L, 'title', 'A1')),
  pg_temp.op('tasks', :D, jsonb_build_object('list_id', :I1, 'title', 'D')),
  pg_temp.op('task_comments', 'f9400000-0000-4000-8000-000000000001', jsonb_build_object('task_id', :A1, 'body', 'uwaga', 'posted_at', '2026-11-28T10:00:00Z')),
  pg_temp.op('task_dependencies', 'f9400000-0000-4000-8000-000000000002', jsonb_build_object('predecessor_id', :A, 'successor_id', :D))
))), null, 'dane testowe');

reset role;
insert into public.scope_members (scope_id, user_id, role) values (:W1, :S, 'editor'), (:W1, :B, 'editor'), (:W2, :B, 'editor');

select pg_temp.login(:S);
insert into pulls values ('s0', public.pull_changes('{}'));
select pg_temp.login(:B);
insert into pulls values ('b0', public.pull_changes('{}'));

-- Edytor tylko przestrzeni źródłowej nie ma prawa pisać w docelowej.
select pg_temp.login(:S);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(pg_temp.op('lists', :L, jsonb_build_object('scope_id', :W2))))), 'TP003',
  'bez dostępu do przestrzeni docelowej listy nie da się przenieść');

select pg_temp.login(:O);
select isnt(pg_temp.codes(public.push_changes(jsonb_build_array(pg_temp.op('lists', :I1, jsonb_build_object('scope_id', :W2))))), null,
  'Inboxu nie da się przenieść (jeden na przestrzeń)');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(pg_temp.op('lists', :L, jsonb_build_object('scope_id', :W2))))), null,
  'właściciel obu przestrzeni przenosi projekt');

reset role;
select is((select count(*) from public.tasks where list_id = :L and scope_id = :W2), 2::bigint, 'zadanie i podzadanie w nowej przestrzeni');
select is((select scope_id from public.task_comments where id = 'f9400000-0000-4000-8000-000000000001'), :W2::uuid, 'komentarz podzadania też');
select isnt((select deleted_at from public.task_dependencies where id = 'f9400000-0000-4000-8000-000000000002'), null,
  'zależność z zadaniem, które zostało w starej przestrzeni, usunięta');
select is((select count(*) from public.scope_departures where scope_id = :W1), 1::bigint, 'jeden nagrobek: lista (zadania idą z nią)');

select pg_temp.login(:S);
insert into pulls values ('s1', public.pull_changes(pg_temp.since((select value from pulls where name = 's0'))));
select is(pg_temp.gone((select value from pulls where name = 's1'), 'lists'), 'f9100000-0000-4000-8000-000000000003',
  'osoba tylko ze starej przestrzeni dostaje `_gone` listy');
select is(pg_temp.gone(public.pull_changes('{}'), 'lists'), '', '… ale nie w pełnym pobraniu od zera');

select pg_temp.login(:B);
insert into pulls values ('b1', public.pull_changes(pg_temp.since((select value from pulls where name = 'b0'))));
select is(pg_temp.gone((select value from pulls where name = 'b1'), 'lists'), '', 'osoba z obu przestrzeni nie dostaje `_gone`…');
select ok(pg_temp.has_row((select value from pulls where name = 'b1'), 'tasks', :A1), '… tylko przeniesione wiersze z nowym zakresem');

-- Pojedyncze zadanie główne na listę w innej przestrzeni.
select pg_temp.login(:O);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(pg_temp.op('tasks', :D, jsonb_build_object('list_id', :I2))))), null, 'zadanie D do Inboxu celu');
select pg_temp.login(:S);
select is(pg_temp.gone(public.pull_changes(pg_temp.since((select value from pulls where name = 's1'))), 'tasks'), 'f9200000-0000-4000-8000-00000000000d',
  'osoba tylko ze starej przestrzeni dostaje `_gone` zadania');

-- Powrót listy: nagrobek nie usuwa jej tym, którzy znowu ją widzą.
select pg_temp.login(:O);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(pg_temp.op('lists', :L, jsonb_build_object('scope_id', :W1))))), null, 'projekt wraca');
select pg_temp.login(:S);
select ok(pg_temp.gone(public.pull_changes(pg_temp.since((select value from pulls where name = 's0'))), 'lists') = ''
  and pg_temp.has_row(public.pull_changes(pg_temp.since((select value from pulls where name = 's0'))), 'lists', :L),
  'po powrocie: lista w przyroście, bez `_gone`');

select * from finish();
rollback;
