-- v1.x: stan zaproszenia w `list_invites` (konto założone, ostatnie logowanie).
-- Uruchomienie: npm run test:db
begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

insert into auth.users (id, email, created_at, last_sign_in_at) values
  ('00000000-0000-4000-8000-0000000000c1', 'admin-stan@test.local', now(), now()),
  ('00000000-0000-4000-8000-0000000000c2', 'zalogowana@stan.test', '2026-12-01 10:00+00', '2026-12-02 08:00+00'),
  ('00000000-0000-4000-8000-0000000000c3', 'niepotwierdzona@stan.test', '2026-12-03 10:00+00', null),
  ('00000000-0000-4000-8000-0000000000c4', 'ktos@domena-stan.test', '2026-11-20 10:00+00', '2026-11-21 10:00+00'),
  ('00000000-0000-4000-8000-0000000000c5', 'ktos-inny@domena-stan.test', '2026-11-25 10:00+00', '2026-12-04 10:00+00');
insert into public.app_admins (user_id) values ('00000000-0000-4000-8000-0000000000c1');
insert into public.allowed_emails (pattern) values
  ('zalogowana@stan.test'), ('niepotwierdzona@stan.test'), ('czeka@stan.test'), ('@domena-stan.test');

select set_config('role', 'authenticated', true),
       set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-0000000000c1', 'role', 'authenticated')::text, true);

select results_eq(
  $$ select accounts, account_created_at, last_sign_in_at from public.list_invites() where pattern = 'zalogowana@stan.test' $$,
  $$ values (1, '2026-12-01 10:00+00'::timestamptz, '2026-12-02 08:00+00'::timestamptz) $$, 'konto i logowanie');
select results_eq(
  $$ select accounts, account_created_at, last_sign_in_at from public.list_invites() where pattern = 'niepotwierdzona@stan.test' $$,
  $$ values (1, '2026-12-03 10:00+00'::timestamptz, null::timestamptz) $$, 'konto bez potwierdzonego logowania');
select results_eq(
  $$ select accounts, account_created_at, last_sign_in_at from public.list_invites() where pattern = 'czeka@stan.test' $$,
  $$ values (0, null::timestamptz, null::timestamptz) $$, 'bez konta');
select results_eq(
  $$ select accounts, account_created_at, last_sign_in_at from public.list_invites() where pattern = '@domena-stan.test' $$,
  $$ values (2, '2026-11-20 10:00+00'::timestamptz, '2026-12-04 10:00+00'::timestamptz) $$, 'domena: pierwsze konto, ostatnie logowanie');

select * from finish();
rollback;
