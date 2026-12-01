-- v1.x: dokumenty projektu, etap D2 (SPECYFIKACJA M23) — powiązania zadań z dokumentami: pola wyliczane,
-- jedna przestrzeń (TP004), niezmienne klucze, dostęp gości, historia zadania („Ukończ mimo to”),
-- przeniesienie projektu i usunięcie zadania na stałe.
-- Uruchomienie: npm run test:db
begin;
create extension if not exists pgtap with schema extensions;
select plan(20);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000e1', 'wlasciciel-pow@test.local'),
  ('00000000-0000-4000-8000-0000000000e2', 'edytor-pow@test.local');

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
create function pg_temp.doc(p_folder uuid, p_title text) returns jsonb language sql as $$
  select jsonb_build_object('folder_id', p_folder, 'kind', 'file', 'title', p_title, 'status', 'required', 'sort_key', 'n')
$$;
create function pg_temp.task(p_list uuid, p_title text) returns jsonb language sql as $$
  select jsonb_build_object('list_id', p_list, 'title', p_title, 'status', 'todo', 'sort_key', 'n')
$$;
create function pg_temp.link(p_task uuid, p_doc uuid, p_role text) returns jsonb language sql as $$
  select jsonb_build_object('task_id', p_task, 'document_id', p_doc, 'role', p_role)
$$;

\set O '''00000000-0000-4000-8000-0000000000e1'''
\set E '''00000000-0000-4000-8000-0000000000e2'''
\set W '''fe000000-0000-4000-8000-000000000001'''
\set W2 '''fe000000-0000-4000-8000-000000000002'''
\set P '''fe100000-0000-4000-8000-00000000000e'''
\set PV '''fe100000-0000-4000-8000-00000000000a'''
\set P2 '''fe100000-0000-4000-8000-000000000002'''
\set RP '''fe200000-0000-4000-8000-00000000000e'''
\set RP2 '''fe200000-0000-4000-8000-000000000002'''
\set F '''fe200000-0000-4000-8000-0000000000f1'''
\set D '''fe300000-0000-4000-8000-00000000000e'''
\set DW '''fe300000-0000-4000-8000-0000000000f1'''
\set D2 '''fe300000-0000-4000-8000-000000000002'''
\set T '''fe400000-0000-4000-8000-00000000000e'''
\set TV '''fe400000-0000-4000-8000-00000000000a'''
\set TX '''fe400000-0000-4000-8000-0000000000ff'''
\set LR '''fe500000-0000-4000-8000-000000000001'''
\set LW '''fe500000-0000-4000-8000-000000000002'''
\set LF '''fe500000-0000-4000-8000-000000000003'''
\set LX '''fe500000-0000-4000-8000-000000000004'''

select pg_temp.login(:O);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('workspaces', :W, '{"name":"Dokumenty"}'),
  pg_temp.op('workspaces', :W2, '{"name":"Druga"}'),
  pg_temp.op('lists', :P, jsonb_build_object('scope_id', :W, 'kind', 'project', 'name', 'Budowa')),
  pg_temp.op('lists', :PV, jsonb_build_object('scope_id', :W, 'kind', 'project', 'name', 'Podgląd', 'guest_access', 'view')),
  pg_temp.op('lists', :P2, jsonb_build_object('scope_id', :W2, 'kind', 'project', 'name', 'Obcy')),
  pg_temp.op('doc_folders', :RP, jsonb_build_object('root_list_id', :P, 'sort_key', 'n')),
  pg_temp.op('doc_folders', :RP2, jsonb_build_object('root_list_id', :P2, 'sort_key', 'n')),
  pg_temp.op('doc_folders', :F, jsonb_build_object('scope_id', :W, 'name', 'Wzory', 'sort_key', 'n')),
  pg_temp.op('documents', :D, pg_temp.doc(:RP, 'Pozwolenie')),
  pg_temp.op('documents', :DW, pg_temp.doc(:F, 'Wzór umowy')),
  pg_temp.op('documents', :D2, pg_temp.doc(:RP2, 'Obcy dokument')),
  pg_temp.op('tasks', :T, pg_temp.task(:P, 'Rozpocząć budowę')),
  pg_temp.op('tasks', :TV, pg_temp.task(:PV, 'Odebrać')),
  pg_temp.op('tasks', :TX, pg_temp.task(:P, 'Do usunięcia'))
))), null, 'przestrzenie, projekty, dokumenty i zadania');

-- ── Pola wyliczane i reguły ──────────────────────────────────────────────────────────────────
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('task_documents', :LR, pg_temp.link(:T, :D, 'requires')),
  pg_temp.op('task_documents', :LW, pg_temp.link(:T, :DW, 'reference') || '{"required_status": "review", "waived_at": "2026-12-01T10:00:00Z"}'),
  pg_temp.op('task_documents', :LX, pg_temp.link(:TX, :D, 'produces'))))), null, 'powiązania: wymaga, dotyczy, tworzy');
select results_eq(
  $$ select scope_id::text, required_status, waived_at from public.task_documents
      where id in ('fe500000-0000-4000-8000-000000000001', 'fe500000-0000-4000-8000-000000000002') order by id $$,
  $$ values ('fe000000-0000-4000-8000-000000000001', 'ready', null::timestamptz),
            ('fe000000-0000-4000-8000-000000000001', null, null::timestamptz) $$,
  'zakres z zadania; „wymaga” domyślnie „Gotowy”; „dotyczy” bez statusu i bez pominięcia');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('task_documents', gen_random_uuid(), pg_temp.link(:T, :D2, 'reference'))))), 'TP004', 'dokument z innej przestrzeni odrzucony');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('task_documents', gen_random_uuid(), pg_temp.link(:T, :D, 'requires'))))), '23505', 'to samo powiązanie pod innym id odrzucone');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('task_documents', :LR, '{"role": "reference"}')))), 'TP005', 'rola powiązania jest niezmienna');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('task_documents', :LR, '{"required_status": "review"}')))), null, 'wymagany status można zmienić');

-- ── Historia zadania ─────────────────────────────────────────────────────────────────────────
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('task_documents', :LR, '{"waived_at": "2026-12-01T12:00:00Z"}'),
  pg_temp.op('tasks', :T, '{"status": "done", "completed_at": "2026-12-01T12:00:00Z"}')))), null, '„Ukończ mimo to”: pominięcie i ukończenie');
select ok(exists (select 1 from public.activity_log where row_id = :T and table_name = 'task_documents'
                   and changes @> '{"doc_waived": {"title": "Pozwolenie", "role": "requires"}}'),
  'historia zadania: pominięty brak dokumentu');
select ok(exists (select 1 from public.activity_log where row_id = :T and changes @> '{"doc_linked": {"title": "Pozwolenie"}}'),
  'historia zadania: powiązanie dokumentu');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('task_documents', :LW, '{"deleted_at": "2026-12-01T12:05:00Z"}')))), null, 'usunięcie powiązania');
select ok(exists (select 1 from public.activity_log where row_id = :T and changes @> '{"doc_unlinked": {"title": "Wzór umowy", "role": "reference"}}'),
  'historia zadania: usunięte powiązanie');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('task_documents', :LW, '{"deleted_at": null}')))), null, 'powiązanie wraca');

-- ── Goście ───────────────────────────────────────────────────────────────────────────────────
reset role;
insert into public.scope_members (scope_id, user_id, role) values (:W, :E, 'editor');
select pg_temp.login(:E);
select is((select count(*)::int from public.task_documents where scope_id = :W), 3, 'edytor widzi powiązania zadań');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('task_documents', gen_random_uuid(), pg_temp.link(:TV, :DW, 'reference'))))), 'TP003',
  'edytor: nie wiąże dokumentu z zadaniem w projekcie tylko do podglądu');
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('task_documents', :LR, '{"waived_at": null}')))), null, 'edytor zmienia powiązanie w projekcie z edycją');

-- ── Przeniesienie projektu i usunięcie zadania ───────────────────────────────────────────────
select pg_temp.login(:O);
select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('lists', :P, jsonb_build_object('scope_id', :W2))))), null, 'projekt do innej przestrzeni');
select results_eq(
  $$ select id::text, scope_id::text, deleted_at is not null from public.task_documents
      where id in ('fe500000-0000-4000-8000-000000000001', 'fe500000-0000-4000-8000-000000000002') order by id $$,
  $$ values ('fe500000-0000-4000-8000-000000000001', 'fe000000-0000-4000-8000-000000000002', false),
            ('fe500000-0000-4000-8000-000000000002', 'fe000000-0000-4000-8000-000000000002', true) $$,
  'powiązanie z dokumentem projektu idzie z nim, z dokumentem przestrzeni — znika');

select is(pg_temp.codes(public.push_changes(jsonb_build_array(
  pg_temp.op('tasks', :TX, '{"deleted_at": "2026-12-01T13:00:00Z"}')))), null, 'zadanie z powiązaniem do kosza');
select public.purge_tasks(array[:TX::uuid]);
select is((select count(*)::int from public.task_documents where id = :LX), 0, 'usunięcie zadania na stałe usuwa jego powiązania');

select * from finish();
rollback;
