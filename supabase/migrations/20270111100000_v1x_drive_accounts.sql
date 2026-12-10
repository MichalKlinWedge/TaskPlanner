-- Dysk Google, etap G1 (PoC): konto Dysku użytkownika (docs/DOKUMENTY_GOOGLE_DRIVE.md, docs/USLUGI.md § Google Drive API).
--
--   * `drive_accounts` — połączone konto Google z zakresem `drive.file` (osobna zgoda, niezależna od kalendarza).
--     Pisze tylko Edge Function `drive` (`service_role`); token odświeżania w Vault `drive_account:<id>`
--     (`drive_secret_set/get`). `changes_token` = punkt startowy `changes.list`, `channel` = kanał `changes.watch`,
--     `sync_state` = dziennik PoC (ostatnie powiadomienia i zmiany — odpowiedzi na pytania z §6 planu).
--   * Na etapie PoC klient czyta swoje wiersze bezpośrednio (RLS, bez `secret_id`); synchronizacja przez
--     `pull_changes` (tabela tylko do odczytu, `row_version`) dojdzie w G2.

create table public.drive_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Adres konta Google (z `id_token`); to samo konto połączone ponownie nadpisuje wiersz.
  email text not null check (length(email) between 3 and 320),
  status text not null default 'active' check (status in ('active', 'error', 'revoked')),
  -- Zakresy przyznane na ekranie zgody (`drive.file` wymagany).
  scopes text[] not null default '{}',
  last_error text check (last_error is null or length(last_error) <= 500),
  -- `changes.getStartPageToken` / `newStartPageToken` z ostatniego `changes.list`.
  changes_token text,
  -- Kanał `changes.watch`: `{ id, resourceId, token, expiration }` (token kanału porównywany w webhooku).
  channel jsonb,
  sync_state jsonb not null default '{}' check (jsonb_typeof(sync_state) = 'object'),
  secret_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, email)
);
create index drive_accounts_channel on public.drive_accounts ((channel ->> 'id'));

create function public.drive_account_touch() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;
create trigger touch before update on public.drive_accounts for each row execute function public.drive_account_touch();
-- Odłączenie / usunięcie konta Task Plannera zabiera token z Vault.
create trigger drop_secret after delete on public.drive_accounts for each row execute function public.drop_account_secret();

alter table public.drive_accounts enable row level security;
revoke all on public.drive_accounts from anon, authenticated;
grant all on public.drive_accounts to service_role;
create policy own on public.drive_accounts for select to authenticated using (user_id = auth.uid());
grant select (id, user_id, email, status, scopes, last_error, changes_token, channel, sync_state, created_at, updated_at)
  on public.drive_accounts to authenticated;

-- ── Token w Vault (Edge Function `drive`, service_role) ──────────────────────────────────────

create function public.drive_secret_set(p_account uuid, p_secret text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  sid uuid;
begin
  select secret_id into sid from public.drive_accounts where id = p_account for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'Brak konta Dysku';
  end if;
  if sid is null then
    sid := vault.create_secret(p_secret, 'drive_account:' || p_account, 'Token odświeżania Dysku Google');
    update public.drive_accounts set secret_id = sid where id = p_account;
  else
    perform vault.update_secret(sid, p_secret);
  end if;
end $$;

create function public.drive_secret_get(p_account uuid) returns text
language sql stable security definer set search_path = '' as $$
  select s.decrypted_secret
    from public.drive_accounts a
    join vault.decrypted_secrets s on s.id = a.secret_id
   where a.id = p_account;
$$;

revoke execute on function public.drive_secret_set(uuid, text), public.drive_secret_get(uuid) from public, anon, authenticated;
grant execute on function public.drive_secret_set(uuid, text), public.drive_secret_get(uuid) to service_role;
