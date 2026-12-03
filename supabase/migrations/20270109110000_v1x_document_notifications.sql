-- v1.x (M23, D5): powiadomienia o dokumentach projektu.
--
--   * `document_version` — nowa wersja dokumentu (grupa „Dokumenty”; seria wersji scala się w 10 min),
--   * `document_status`  — zmiana statusu dokumentu przez kogoś innego,
--   * `document_ready`   — dokument osiągnął status wymagany przez otwarte zadanie („wymaga”, bez pominięcia):
--                          dostaje je odpowiedzialny za zadanie (kliknięcie otwiera zadanie — można je ukończyć),
--   * `document_expiring` — ważność (`valid_until`) kończy się za 30 albo 7 dni (grupa „Integracje i konto”,
--                          codziennie przez `pg_cron`, także w przestrzeni jednej osoby).
--
-- Odbiorcy zmian (wersja, status): konto odpowiedzialnego za dokument (`owner_id` → konto współpracownika)
-- i odpowiedzialni za otwarte zadania powiązane z dokumentem — nigdy autor zmiany, tylko w przestrzeniach
-- z innymi członkami i tylko ci, którzy widzą dokument (dostęp gościa do projektu). Id dokumentu w `data.document`.
-- Migracja addytywna: szerszy `check` rodzaju, nowe funkcje, wyzwalacze i zadanie `pg_cron`.

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'assigned', 'comment', 'participant', 'completed', 'invite', 'owner_offer', 'member_joined', 'member_left',
  'member_removed', 'role_changed', 'due_changed', 'delivery_failed', 'connection_error', 'calendar_error', 'ai_error',
  'storage_quota', 'document_version', 'document_status', 'document_ready', 'document_expiring'));

-- Czy członek widzi dokument (projekt: dostęp do listy; folder przestrzeni: członkostwo).
create function public.document_visible_to(p_doc public.documents, p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_doc.deleted_at is null
     and exists (select 1 from public.scope_members m where m.scope_id = p_doc.scope_id and m.user_id = p_user)
     and (p_doc.list_id is null or public.list_access(p_doc.list_id, p_user) in ('view', 'edit'))
$$;

-- Status spełnia wymagany (kolejność jak core `statusSatisfies`; „Nieaktualny” nie spełnia nigdy).
create function public.document_status_satisfies(p_status text, p_required text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(array_position(array['required', 'draft', 'review', 'ready'], p_status), 0)
         >= coalesce(array_position(array['required', 'draft', 'review', 'ready'], coalesce(p_required, 'ready')), 5)
$$;

-- Konta zainteresowane dokumentem: odpowiedzialny za dokument i odpowiedzialni za jego otwarte zadania.
create function public.document_watchers(p_doc public.documents) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select distinct u from (
    select public.collaborator_account(p_doc.scope_id, p_doc.owner_id) as u where p_doc.owner_id is not null
    union all
    select public.task_responsible_account(t.scope_id, t.assignee_id, t.created_by)
      from public.task_documents l join public.tasks t on t.id = l.task_id
     where l.document_id = p_doc.id and l.deleted_at is null and t.deleted_at is null and t.status not in ('done', 'cancelled')
  ) w where u is not null
$$;

create function public.notify_document(p_user uuid, p_kind text, p_doc public.documents, p_actor uuid, p_data jsonb,
                                       p_task uuid default null, p_group text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_user is null or not public.document_visible_to(p_doc, p_user) then
    return;
  end if;
  perform public.notify(p_user, p_kind, p_actor,
                        jsonb_build_object('title', left(p_doc.title, 200), 'document', p_doc.id) || coalesce(p_data, '{}'),
                        p_task, p_doc.scope_id, p_group);
end $$;

-- ── Status ───────────────────────────────────────────────────────────────────────────────────

create function public.notify_document_status() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := public.notification_actor();
  ready uuid[] := '{}';
  r record;
  u uuid;
begin
  if actor is null or new.deleted_at is not null or new.status is not distinct from old.status
     or not public.scope_has_others(new.scope_id, actor) then
    return null;
  end if;
  -- Dokument gotowy dla czekającego zadania (wcześniej nie spełniał wymagania).
  for r in
    select t.*, l.required_status from public.task_documents l join public.tasks t on t.id = l.task_id
     where l.document_id = new.id and l.role = 'requires' and l.deleted_at is null and l.waived_at is null
       and t.deleted_at is null and t.status not in ('done', 'cancelled')
       and public.document_status_satisfies(new.status, l.required_status)
       and not public.document_status_satisfies(old.status, l.required_status)
  loop
    u := public.task_responsible_account(r.scope_id, r.assignee_id, r.created_by);
    if u is null or u = actor then
      continue;
    end if;
    perform public.notify_document(u, 'document_ready', new, actor, jsonb_build_object('label', left(r.title, 200), 'status', new.status), r.id);
    ready := ready || u;
  end loop;
  for u in select w from public.document_watchers(new) w loop
    if u <> actor and not (u = any(ready)) then
      perform public.notify_document(u, 'document_status', new, actor,
        jsonb_build_object('status', new.status, 'statusBefore', old.status), null, 'docstatus:' || new.id);
    end if;
  end loop;
  return null;
end $$;
create trigger z_notify_status after update of status on public.documents
  for each row execute function public.notify_document_status();

-- ── Wersje ───────────────────────────────────────────────────────────────────────────────────

create function public.notify_document_version() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := public.notification_actor();
  doc public.documents;
  u uuid;
begin
  if actor is null or new.deleted_at is not null then
    return null;
  end if;
  select * into doc from public.documents d where d.id = new.document_id;
  if doc.id is null or doc.deleted_at is not null or not public.scope_has_others(doc.scope_id, actor) then
    return null;
  end if;
  for u in select w from public.document_watchers(doc) w loop
    if u <> actor then
      perform public.notify_document(u, 'document_version', doc, actor, jsonb_build_object('label', left(new.name, 200)), null, 'docversion:' || doc.id);
    end if;
  end loop;
  return null;
end $$;
create trigger z_notify_version after insert on public.document_versions
  for each row execute function public.notify_document_version();

-- ── Wygasające (codziennie) ──────────────────────────────────────────────────────────────────

-- Odbiorca: odpowiedzialny za dokument, a bez niego — autor dokumentu. Raz na próg (30 i 7 dni).
create function public.notify_documents_expiring() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  u uuid;
  n integer := 0;
begin
  for r in
    select d as doc, (d.valid_until - current_date) as days from public.documents d
     where d.deleted_at is null and d.status <> 'obsolete' and d.valid_until in (current_date + 30, current_date + 7)
  loop
    u := coalesce(public.collaborator_account((r.doc).scope_id, (r.doc).owner_id), (r.doc).created_by);
    if u is null or exists (select 1 from public.notifications x where x.user_id = u and x.group_key = 'docexpiring:' || (r.doc).id || ':' || r.days) then
      continue;
    end if;
    perform public.notify_document(u, 'document_expiring', r.doc, null,
      jsonb_build_object('due', (r.doc).valid_until::text, 'days', r.days), null, 'docexpiring:' || (r.doc).id || ':' || r.days);
    n := n + 1;
  end loop;
  return n;
end $$;

revoke execute on function public.document_visible_to(public.documents, uuid), public.document_watchers(public.documents),
  public.notify_document(uuid, text, public.documents, uuid, jsonb, uuid, text), public.notify_document_status(),
  public.notify_document_version(), public.notify_documents_expiring() from anon, authenticated, public;
grant execute on function public.notify_documents_expiring() to service_role;

select cron.schedule('taskplanner-documents-expiring', '17 6 * * *', $$ select public.notify_documents_expiring(); $$);
