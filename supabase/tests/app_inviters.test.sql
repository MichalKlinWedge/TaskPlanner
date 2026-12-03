-- v1.x: uprawnienie „może zapraszać do aplikacji” (`app_inviters`, `app_role`, `grant_app_inviter`,
-- `revoke_app_inviter`, `list_app_inviters`; zawężone `list_invites` / `add_invite` / `remove_invite`).
-- Uruchomienie: npm run test:db
begin;
create extension if not exists pgtap with schema extensions;
select plan(25);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000b1', 'admin-zapr2@test.local'),
  ('00000000-0000-4000-8000-0000000000b2', 'zapraszajacy@test.local'),
  ('00000000-0000-4000-8000-0000000000b3', 'zwykly-zapr2@test.local');
insert into public.app_admins (user_id) values ('00000000-0000-4000-8000-0000000000b1');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('role', 'authenticated', true),
         set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;

-- Zwykłe konto: brak roli, nie nadaje uprawnień.
select pg_temp.login('00000000-0000-4000-8000-0000000000b3');
select is(public.app_role(), null, 'zwykłe konto bez roli');
select throws_ok($$ select public.grant_app_inviter('zwykly-zapr2@test.local') $$, '42501', null, 'zwykłe konto nie nadaje uprawnień');
select throws_ok($$ select * from public.list_app_inviters() $$, '42501', null, 'zwykłe konto nie widzi zapraszających');
select throws_ok($$ select * from public.app_inviters $$, '42501', null, 'tabela zapraszających niewidoczna');

-- Administrator nadaje uprawnienie.
select pg_temp.login('00000000-0000-4000-8000-0000000000b1');
select is(public.app_role(), 'admin', 'rola administratora');
select throws_ok($$ select public.grant_app_inviter('nikt@test.local') $$, 'P0002', null, 'tylko istniejące konto');
select throws_ok($$ select public.grant_app_inviter('admin-zapr2@test.local') $$, '22023', null, 'administrator nie potrzebuje uprawnienia');
select is(public.grant_app_inviter(' Zapraszajacy@test.local '), '00000000-0000-4000-8000-0000000000b2'::uuid, 'nadanie uprawnienia');
select lives_ok($$ select public.grant_app_inviter('zapraszajacy@test.local') $$, 'ponowne nadanie bez błędu');
select lives_ok($$ select public.add_invite('od-admina@example.com', 'A') $$, 'wpis administratora');

-- Zapraszający.
select pg_temp.login('00000000-0000-4000-8000-0000000000b2');
select is(public.app_role(), 'inviter', 'rola zapraszającego');
select is(public.is_app_admin(), false, 'zapraszający nie jest administratorem');
select throws_ok($$ select public.add_invite('@cala-domena.pl') $$, '42501', null, 'domena tylko dla administratora');
select throws_ok($$ select public.add_invite('zwykly-zapr2@test.local') $$, '23505', null, 'osoba z kontem — udostępnij przestrzeń');
select throws_ok($$ select public.add_invite('od-admina@example.com') $$, '23505', null, 'adres już zaproszony przez kogoś innego');
select lives_ok($$ select public.add_invite(' Nowa@Example.com ', 'Nowa') $$, 'dodanie adresu');
select lives_ok($$ select public.add_invite('nowa@example.com', 'Nowa K.') $$, 'zmiana notatki własnego wpisu');
select results_eq($$ select pattern, note, mine from public.list_invites() $$,
  $$ values ('nowa@example.com', 'Nowa K.', true) $$, 'widzi tylko własne wpisy');
select is(public.remove_invite('od-admina@example.com'), false, 'nie usuwa cudzego wpisu');
select throws_ok($$ select public.list_app_inviters() $$, '42501', null, 'nie zarządza zapraszającymi');

-- Limit na dobę.
select lives_ok($$ select public.add_invite('limit' || n || '@example.com') from generate_series(2, public.app_inviter_daily_limit()) n $$, 'do limitu');
select throws_ok($$ select public.add_invite('ponad-limit@example.com') $$, '54000', null, 'ponad limit dobowy');

-- Administrator widzi autora i odbiera uprawnienie; wpisy zostają.
select pg_temp.login('00000000-0000-4000-8000-0000000000b1');
select results_eq($$ select email, invites from public.list_app_inviters() $$,
  $$ values ('zapraszajacy@test.local', public.app_inviter_daily_limit()) $$, 'lista zapraszających z liczbą wpisów');
select is(public.revoke_app_inviter('00000000-0000-4000-8000-0000000000b2'), true, 'odebranie uprawnienia');
select is((select invited_by_email from public.list_invites() where pattern = 'nowa@example.com'), 'zapraszajacy@test.local',
  'wpis zostaje z autorem');

select * from finish();
rollback;
