-- v1.x: uprawnienie „może zapraszać do aplikacji”, nadawane przez administratora innym kontom.
--
-- Zapraszający (`app_inviters`) widzi w Ustawieniach → „Zaproszenia” tylko adresy, które sam dodał,
-- dodaje wyłącznie dokładne adresy (bez całych domen), najwyżej `app_inviter_daily_limit()` na dobę,
-- i usuwa tylko własne. Administrator widzi wszystko (z autorem wpisu) i zarządza zapraszającymi:
-- `list_app_inviters`, `grant_app_inviter(email)` (tylko istniejące konto), `revoke_app_inviter(user)`.
-- Odebranie uprawnienia nie usuwa adresów, które ta osoba już dodała.
-- Rola konta dla klienta: `app_role()` = 'admin' | 'inviter' | null.

create table public.app_inviters (
  user_id uuid primary key references auth.users (id) on delete cascade,
  granted_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
comment on table public.app_inviters is 'Konta, które mogą dopisywać adresy do allowed_emails (nadaje administrator).';
alter table public.app_inviters enable row level security;
revoke all on public.app_inviters from public, anon, authenticated;
grant select, insert, delete on public.app_inviters to service_role;

-- Kto dodał wpis (null = administrator sprzed tej migracji albo SQL Editor).
alter table public.allowed_emails add column invited_by uuid references auth.users (id) on delete set null;
create index allowed_emails_invited_by on public.allowed_emails (invited_by, created_at);

create function public.app_inviter_daily_limit() returns integer
language sql immutable set search_path = '' as $$ select 20 $$;

create function public.app_role() returns text
language sql stable security definer set search_path = '' as $$
  select case
    when auth.uid() is null then null
    when exists (select 1 from public.app_admins a where a.user_id = auth.uid()) then 'admin'
    when exists (select 1 from public.app_inviters i where i.user_id = auth.uid()) then 'inviter'
  end
$$;

create function public.require_app_inviter() returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_role text := public.app_role();
begin
  if v_role is null then
    raise exception 'Tylko administrator aplikacji albo osoba z uprawnieniem do zapraszania' using errcode = '42501';
  end if;
  return v_role;
end $$;

-- Lista: administrator — wszystkie wpisy z autorem; zapraszający — tylko własne.
drop function public.list_invites();
create function public.list_invites()
returns table (pattern text, note text, created_at timestamptz, accounts integer, invited_by_email text, mine boolean)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_admin boolean := public.require_app_inviter() = 'admin';
begin
  return query
    select a.pattern, a.note, a.created_at,
      (select count(*)::integer from auth.users u
        where lower(u.email) = a.pattern
           or (left(a.pattern, 1) = '@' and right(lower(u.email), length(a.pattern)) = a.pattern)),
      (select lower(u.email)::text from auth.users u where u.id = a.invited_by),
      a.invited_by is not distinct from auth.uid()
    from public.allowed_emails a
    where v_admin or a.invited_by = auth.uid()
    order by a.created_at desc, a.pattern;
end $$;

create or replace function public.add_invite(p_pattern text, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_role text := public.require_app_inviter();
  v_pattern text := lower(btrim(coalesce(p_pattern, '')));
  v_note text := nullif(btrim(left(coalesce(p_note, ''), 200)), '');
begin
  if v_role = 'admin' then
    insert into public.allowed_emails (pattern, note, invited_by)
      values (v_pattern, v_note, auth.uid())
      on conflict (pattern) do update set note = excluded.note;
    return;
  end if;

  if left(v_pattern, 1) = '@' then
    raise exception 'Całą domenę może zaprosić tylko administrator — wpisz dokładny adres' using errcode = '42501';
  end if;
  if exists (select 1 from public.allowed_emails a where a.pattern = v_pattern and a.invited_by = auth.uid()) then
    update public.allowed_emails set note = v_note where pattern = v_pattern;
    return;
  end if;
  if exists (select 1 from auth.users u where lower(u.email) = v_pattern) then
    raise exception 'Ta osoba ma już konto — udostępnij jej przestrzeń („Udostępnij”)' using errcode = '23505';
  end if;
  if exists (select 1 from public.allowed_emails a
      where a.pattern = v_pattern or (left(a.pattern, 1) = '@' and right(v_pattern, length(a.pattern)) = a.pattern)) then
    raise exception 'Ten adres jest już zaproszony — ta osoba może założyć konto' using errcode = '23505';
  end if;
  if (select count(*) from public.allowed_emails a
      where a.invited_by = auth.uid() and a.created_at > now() - interval '1 day') >= public.app_inviter_daily_limit() then
    raise exception 'Limit % zaproszeń na dobę — spróbuj jutro albo poproś administratora', public.app_inviter_daily_limit() using errcode = '54000';
  end if;
  insert into public.allowed_emails (pattern, note, invited_by) values (v_pattern, v_note, auth.uid());
end $$;

create or replace function public.remove_invite(p_pattern text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_admin boolean := public.require_app_inviter() = 'admin';
begin
  delete from public.allowed_emails
    where pattern = lower(btrim(p_pattern)) and (v_admin or invited_by = auth.uid());
  return found;
end $$;

-- Zapraszający (tylko dla administratora): konto, kto nadał, ile adresów dodało.
create function public.list_app_inviters()
returns table (user_id uuid, email text, created_at timestamptz, granted_by_email text, invites integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_app_admin();
  return query
    select i.user_id, lower(u.email)::text, i.created_at,
      (select lower(g.email)::text from auth.users g where g.id = i.granted_by),
      (select count(*)::integer from public.allowed_emails a where a.invited_by = i.user_id)
    from public.app_inviters i
    join auth.users u on u.id = i.user_id
    order by lower(u.email);
end $$;

create function public.grant_app_inviter(p_email text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid;
begin
  perform public.require_app_admin();
  select u.id into v_user from auth.users u where lower(u.email) = lower(btrim(coalesce(p_email, ''))) limit 1;
  if v_user is null then
    raise exception 'Nie ma konta z tym adresem — najpierw zaproś tę osobę do aplikacji' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.app_admins a where a.user_id = v_user) then
    raise exception 'To konto administratora — może już zapraszać' using errcode = '22023';
  end if;
  insert into public.app_inviters (user_id, granted_by) values (v_user, auth.uid())
    on conflict (user_id) do nothing;
  return v_user;
end $$;

create function public.revoke_app_inviter(p_user uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_app_admin();
  delete from public.app_inviters where user_id = p_user;
  return found;
end $$;

revoke execute on function public.app_inviter_daily_limit(), public.app_role(), public.require_app_inviter(),
  public.list_invites(), public.list_app_inviters(), public.grant_app_inviter(text), public.revoke_app_inviter(uuid)
  from public, anon;
grant execute on function public.app_inviter_daily_limit(), public.app_role(), public.list_invites(),
  public.list_app_inviters(), public.grant_app_inviter(text), public.revoke_app_inviter(uuid) to authenticated;
revoke execute on function public.require_app_inviter() from authenticated;
