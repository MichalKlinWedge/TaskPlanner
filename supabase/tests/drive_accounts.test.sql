-- v1.x: Dysk Google, etap G1 (migracja *_v1x_drive_accounts.sql) — konto zapisuje tylko serwer, token w Vault,
-- klient czyta własne wiersze bez `secret_id`, to samo konto Google = jeden wiersz, usunięcie zabiera token.
-- Uruchomienie: npm run test:db
begin;
create extension if not exists pgtap with schema extensions;
select plan(16);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000003d1', 'drive-a@test.local'),
  ('00000000-0000-4000-8000-0000000003d2', 'drive-b@test.local');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('role', 'authenticated', true),
         set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;

\set A  '''00000000-0000-4000-8000-0000000003d1'''
\set B  '''00000000-0000-4000-8000-0000000003d2'''
\set D  '''e9000000-0000-4000-8000-000000000001'''
\set DB '''e9000000-0000-4000-8000-000000000002'''

-- Konto zapisuje Edge Function `drive` (service_role).
insert into public.drive_accounts (id, user_id, email, scopes) values
  (:D, :A, 'ja@gmail.com', '{openid,email,https://www.googleapis.com/auth/drive.file}'),
  (:DB, :B, 'ty@gmail.com', '{}');
select ok((select status = 'active' and changes_token is null and channel is null and sync_state = '{}' from public.drive_accounts where id = :D),
  'nowe konto: aktywne, bez punktu zmian i kanału');
select throws_ok($$ insert into public.drive_accounts (user_id, email) values ('00000000-0000-4000-8000-0000000003d1', 'ja@gmail.com') $$,
  '23505', null, 'to samo konto Google połączone drugi raz = ten sam wiersz (upsert)');
select throws_ok($$ update public.drive_accounts set status = 'zly' where id = 'e9000000-0000-4000-8000-000000000001' $$,
  '23514', null, 'tylko znane stany');

select public.drive_secret_set(:D, '{"refreshToken":"r1"}');
select public.drive_secret_set(:D, '{"refreshToken":"r2"}');
select is(public.drive_secret_get(:D), '{"refreshToken":"r2"}', 'token w Vault (nadpisany przy ponownym połączeniu)');
select is((select count(*)::int from vault.secrets where name = 'drive_account:' || 'e9000000-0000-4000-8000-000000000001'), 1, 'jeden sekret na konto');
select throws_ok($$ select public.drive_secret_set('e9000000-0000-4000-8000-0000000000ff', 'x') $$, 'P0002', null, 'token tylko dla istniejącego konta');

update public.drive_accounts set channel = '{"id": "kanal-1", "resourceId": "r", "token": "t", "expiration": 1}' where id = :D;
select is((select id from public.drive_accounts where channel ->> 'id' = 'kanal-1'), :D::uuid, 'webhook znajduje konto po id kanału');

-- ── Klient ──
select pg_temp.login(:A);
select is((select count(*)::int from public.drive_accounts), 1, 'klient widzi tylko swoje konto (RLS)');
select is((select email from public.drive_accounts), 'ja@gmail.com', 'klient czyta adres i stan');
select throws_ok($$ select secret_id from public.drive_accounts $$, '42501', null, 'identyfikator sekretu niewidoczny dla klienta');
select throws_ok($$ update public.drive_accounts set status = 'error' $$, '42501', null, 'klient nie zmienia konta');
select throws_ok($$ insert into public.drive_accounts (user_id, email) values (auth.uid(), 'x@gmail.com') $$, '42501', null, 'klient nie zakłada konta');
select throws_ok($$ delete from public.drive_accounts $$, '42501', null, 'klient nie usuwa konta');
select throws_ok($$ select public.drive_secret_get('e9000000-0000-4000-8000-000000000001') $$, '42501', null, 'token z Vault niedostępny dla klienta');
reset role;

-- ── Usunięcie ──
delete from public.drive_accounts where id = :DB;
select is((select count(*)::int from public.drive_accounts where id = :DB), 0, 'odłączenie usuwa wiersz');
delete from auth.users where id = :A;
select is((select count(*)::int from vault.secrets where name = 'drive_account:' || 'e9000000-0000-4000-8000-000000000001'), 0,
  'usunięcie konta Task Plannera zabiera token z Vault');

select * from finish();
rollback;
