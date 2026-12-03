-- v1.x: stan zaproszenia w Ustawieniach → „Zaproszenia” — czy z adresu (domeny) powstało już konto
-- i kiedy ktoś z niego ostatnio się zalogował (`auth.users.created_at`, `last_sign_in_at`).
-- Te same uprawnienia co w `*_v1x_app_inviters.sql`: administrator widzi wszystkie wpisy, zapraszający
-- tylko własne.

drop function public.list_invites();
create function public.list_invites()
returns table (pattern text, note text, created_at timestamptz, accounts integer, invited_by_email text, mine boolean,
  account_created_at timestamptz, last_sign_in_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_admin boolean := public.require_app_inviter() = 'admin';
begin
  return query
    select a.pattern, a.note, a.created_at,
      coalesce(m.accounts, 0),
      (select lower(u.email)::text from auth.users u where u.id = a.invited_by),
      a.invited_by is not distinct from auth.uid(),
      m.first_created,
      m.last_sign_in
    from public.allowed_emails a
    left join lateral (
      select count(*)::integer as accounts, min(u.created_at) as first_created, max(u.last_sign_in_at) as last_sign_in
      from auth.users u
      where lower(u.email) = a.pattern
         or (left(a.pattern, 1) = '@' and right(lower(u.email), length(a.pattern)) = a.pattern)
    ) m on true
    where v_admin or a.invited_by = auth.uid()
    order by a.created_at desc, a.pattern;
end $$;

revoke execute on function public.list_invites() from public, anon;
grant execute on function public.list_invites() to authenticated;
