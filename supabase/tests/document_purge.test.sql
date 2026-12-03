-- v1.x (M23): definitywne usunięcie dokumentu z kosza (`purge_documents`) — dostęp, tylko z kosza (TP007),
-- zakres (wersje, powiązania, historia), nagrobki w `_gone`, pliki do usunięcia i kopia zapasowa pod tym samym id.
-- Uruchomienie: npm run test:db
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000e1', 'wlasciciel-purge-doc@test.local'),
  ('00000000-0000-4000-8000-0000000000e2', 'podglad-purge-doc@test.local');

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
create function pg_temp.gone(p_pull jsonb) returns text language sql as $$
  select coalesce(string_agg((r ->> 'table') || ':' || (r ->> 'id'), ',' order by r ->> 'table', r ->> 'id'), '')
    from jsonb_array_elements(p_pull -> 'tables' -> '_gone') r
$$;
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return null;
exception when others then
  return sqlstate;
end $$;
create temp table pulls (name text primary key, value jsonb);
grant all on pulls to authenticated;

\set O '''00000000-0000-4000-8000-0000000000e1'''
\set V '''00000000-0000-4000-8000-0000000000e2'''
\set W '''fe000000-0000-4000-8000-000000000001'''
\set P '''fe100000-0000-4000-8000-000000000001'''
\set T '''fe150000-0000-4000-8000-000000000001'''
\set R '''fe200000-0000-4000-8000-000000000001'''
\set D '''fe300000-0000-4000-8000-000000000001'''
\set D2 '''fe300000-0000-4000-8000-000000000002'''
\set VER '''fe400000-0000-4000-8000-000000000001'''
\set L '''fe500000-0000-4000-8000-000000000001'''

select pg_temp.login(:O);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('workspaces', :W, '{"name":"Usuwanie dokumentów"}'),
  pg_temp.op('lists', :P, jsonb_build_object('scope_id', :W, 'kind', 'project', 'name', 'Budowa')),
  pg_temp.op('tasks', :T, jsonb_build_object('list_id', :P, 'title', 'Odbiór', 'sort_key', 'n')),
  pg_temp.op('doc_folders', :R, jsonb_build_object('root_list_id', :P, 'sort_key', 'n')),
  pg_temp.op('documents', :D, jsonb_build_object('folder_id', :R, 'kind', 'file', 'title', 'Protokół', 'status', 'draft', 'sort_key', 'n')),
  pg_temp.op('documents', :D2, jsonb_build_object('folder_id', :R, 'kind', 'file', 'title', 'Zostaje', 'status', 'draft', 'sort_key', 'n',
    'relations', jsonb_build_array(jsonb_build_object('kind', 'derived_from', 'id', :D)))),
  pg_temp.op('document_versions', :VER, jsonb_build_object('document_id', :D, 'storage_path', :O || '/docs/' || :D || '/' || :VER || '-p.pdf',
    'name', 'p.pdf', 'mime', 'application/pdf', 'size_bytes', 3, 'uploaded_at', now())),
  pg_temp.op('task_documents', :L, jsonb_build_object('task_id', :T, 'document_id', :D, 'role', 'requires', 'required_status', 'ready'))
))), null, 'projekt, zadanie, dokument z wersją i powiązaniem');

reset role;
insert into public.scope_members (scope_id, user_id, role) values (:W, :V, 'viewer');
-- Plik wersji w Storage (bez niego nie ma czego kasować).
insert into storage.objects (bucket_id, name, owner_id) values ('attachments', :O || '/docs/' || :D || '/' || :VER || '-p.pdf', :O);

select pg_temp.login(:O);
insert into pulls select 'o', public.pull_changes('{}', 1000);
select is(pg_temp.err(format('select public.purge_documents(array[%L]::uuid[])', :D)), 'TP007', 'dokument spoza kosza — odmowa');

select is(pg_temp.codes(public.push_changes(jsonb_build_array(pg_temp.op('documents', :D, jsonb_build_object('deleted_at', now()))))), null, 'dokument do kosza');

select pg_temp.login(:V);
select is(pg_temp.err(format('select public.purge_documents(array[%L]::uuid[])', :D)), 'TP003', 'podgląd przestrzeni — odmowa');

select pg_temp.login(:O);
select is((public.purge_documents(array[:D]::uuid[]) -> 'purged'), jsonb_build_array(:D), 'usunięty');

reset role;
select ok(not exists (select 1 from public.documents where id = :D), 'dokumentu nie ma');
select ok(not exists (select 1 from public.document_versions where document_id = :D)
      and not exists (select 1 from public.task_documents where document_id = :D)
      and not exists (select 1 from public.activity_log where row_id = :D), 'wersje, powiązania i historia też');
select is((select relations from public.documents where id = :D2), jsonb_build_array(jsonb_build_object('kind', 'derived_from', 'id', :D)), 'relacja innego dokumentu zostaje');
select is((select array_agg(path) from public.purged_files where purged_by = :O), array[:O || '/docs/' || :D || '/' || :VER || '-p.pdf'], 'plik wersji do usunięcia');

select pg_temp.login(:V);
select is(pg_temp.gone(public.pull_changes(pg_temp.since((select value from pulls where name = 'o')), 1000)),
  format('document_versions:%s,documents:%s,task_documents:%s', :VER, :D, :L), 'członek dostaje nagrobki dokumentu, wersji i powiązania');

-- Kopia zapasowa: ten sam dokument pod tym samym id — nagrobek znika.
select pg_temp.login(:O);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('documents', :D, jsonb_build_object('folder_id', :R, 'kind', 'file', 'title', 'Protokół', 'status', 'draft', 'sort_key', 'n'))))), null, 'przywrócony z kopii');
reset role;
select ok(not exists (select 1 from public.scope_departures where tbl = 'documents' and row_id = :D), 'nagrobek usunięty');

select * from finish();
rollback;
