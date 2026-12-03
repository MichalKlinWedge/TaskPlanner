-- v1.x (M21 × M23, D5): zdarzenia dokumentów w regułach integracji — `document.created`, `document.version_added`,
-- `document.status_changed`. Ten sam silnik co zdarzenia zadań (`plugins/flush`): wyzwalacze piszą rzut dokumentu
-- do `plugin_outbox` (`table_name` = `documents` / `document_versions`, `task_id` pusty, `row_id` = dokument) tylko
-- wtedy, gdy ktoś w przestrzeni ma włączoną regułę zdarzeniową; silnik dopasowuje reguły członków, którzy widzą
-- dokument (`plugin_document_rules`), i tworzy wysyłki z `plugin_deliveries.document_id`. Ładunek: obiekt `document`
-- z `plugin_document_context` (bez dostępu → pominięta). Na razie tylko webhook (GitLab zakłada zgłoszenia z zadań).
-- Migracja addytywna: nowa kolumna (pusta), funkcje i wyzwalacze.

alter table public.plugin_deliveries add column document_id uuid;
create index plugin_deliveries_document on public.plugin_deliveries (document_id) where document_id is not null;

-- Rzut dokumentu do zdarzeń (bez treści — ta jest w kontekście przy wysyłce).
create function public.plugin_document_state(p_doc public.documents) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('status', p_doc.status, 'title', p_doc.title, 'kind', p_doc.kind, 'deletedAt', p_doc.deleted_at)
$$;

create function public.plugin_document_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not public.plugin_events_wanted(new.scope_id) or new.deleted_at is not null then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then
    return null;
  end if;
  insert into public.plugin_outbox (scope_id, table_name, row_id, task_id, before, after, origin)
  values (new.scope_id, 'documents', new.id, null,
          case when tg_op = 'UPDATE' then public.plugin_document_state(old) end, public.plugin_document_state(new), public.plugin_origin());
  perform public.plugin_kick();
  return null;
end $$;
create trigger plugin_events after insert or update of status on public.documents
  for each row execute function public.plugin_document_changed();

create function public.plugin_document_version_added() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  doc public.documents;
begin
  if new.deleted_at is not null then
    return null;
  end if;
  select * into doc from public.documents d where d.id = new.document_id;
  if doc.id is null or doc.deleted_at is not null or not public.plugin_events_wanted(doc.scope_id) then
    return null;
  end if;
  insert into public.plugin_outbox (scope_id, table_name, row_id, task_id, before, after, origin)
  values (doc.scope_id, 'document_versions', doc.id, null, null,
          public.plugin_document_state(doc) || jsonb_build_object('version', jsonb_build_object('id', new.id, 'name', new.name)), public.plugin_origin());
  perform public.plugin_kick();
  return null;
end $$;
create trigger plugin_events after insert on public.document_versions
  for each row execute function public.plugin_document_version_added();

-- Reguły zdarzeniowe członków, którzy widzą dokument (projekt: dostęp do listy; folder przestrzeni: członkostwo).
create function public.plugin_document_rules(p_document uuid) returns setof public.plugin_rules
language sql stable security definer set search_path = '' as $$
  select r.*
    from public.documents d
    join public.scope_members m on m.scope_id = d.scope_id
    join public.plugin_rules r on r.scope_id = m.user_id
   where d.id = p_document
     and r.enabled and r.deleted_at is null and (r.trigger ->> 'kind') = 'event'
     and (d.list_id is null or public.list_access(d.list_id, m.user_id) is distinct from 'hidden');
$$;

-- Dane dokumentu do ładunku (`PluginDocumentData` w core); `null` — brak dostępu albo dokumentu nie ma.
create function public.plugin_document_context(p_document uuid, p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
           'id', d.id,
           'title', d.title,
           'kind', d.kind,
           'status', d.status,
           'number', d.number,
           'dueDate', d.due_date,
           'validUntil', d.valid_until,
           'workspaceId', d.scope_id,
           'workspace', (select w.name from public.workspaces w where w.id = d.scope_id),
           'listId', d.list_id,
           'list', (select l.name from public.lists l where l.id = d.list_id),
           'version', (select jsonb_build_object('id', v.id, 'name', v.name, 'url', v.url, 'uploadedAt', v.uploaded_at)
                         from public.document_versions v
                        where v.document_id = d.id and v.deleted_at is null
                          and (d.current_version_id is null or v.id = d.current_version_id)
                        order by v.uploaded_at desc limit 1),
           'deletedAt', d.deleted_at)
    from public.documents d
   where d.id = p_document
     and exists (select 1 from public.scope_members m where m.scope_id = d.scope_id and m.user_id = p_user)
     and (d.list_id is null or public.list_access(d.list_id, p_user) is distinct from 'hidden')
$$;

revoke execute on function public.plugin_document_state(public.documents), public.plugin_document_changed(),
  public.plugin_document_version_added(), public.plugin_document_rules(uuid), public.plugin_document_context(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.plugin_document_rules(uuid), public.plugin_document_context(uuid, uuid) to service_role;
