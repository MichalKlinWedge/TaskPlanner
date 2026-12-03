/**
 * Zdarzenia dokumentów w regułach integracji (M21 × M23, D5): `document.created`, `document.version_added`,
 * `document.status_changed` z kolejki `plugin_outbox` (`table_name` = `documents` / `document_versions`, wyzwalacze
 * z `*_v1x_plugin_document_events.sql`) i ładunek z obiektem `document` (`plugin_document_context`). Filtr reguły
 * dotyczy zadań, więc przy dokumentach się go nie stosuje; wysyła tylko webhook.
 */
import { z } from 'zod';

import { DocumentKind, DocumentStatus } from '../schemas/primitives.ts';
import type { PluginEvent } from './events.ts';
import { deliveryId } from './payload.ts';
import type { PluginRule } from './rules.ts';

export const DOCUMENT_EVENTS = ['document.created', 'document.version_added', 'document.status_changed'] as const satisfies readonly PluginEvent[];
export type DocumentEvent = (typeof DOCUMENT_EVENTS)[number];
export const isDocumentEvent = (event: string): event is DocumentEvent => (DOCUMENT_EVENTS as readonly string[]).includes(event);

/** Pluginy, które umieją wysłać zdarzenie dokumentu (GitLab zakłada zgłoszenia z zadań). */
export const DOCUMENT_EVENT_PLUGINS: readonly string[] = ['webhook'];

const State = z.object({ status: DocumentStatus, title: z.string(), kind: DocumentKind.catch('file'), deletedAt: z.string().nullable().catch(null) });

/** Zdarzenia z wiersza kolejki dokumentu (puste — wiersz nie jest o dokumencie albo nic się nie stało). */
export function documentOutboxEvents(row: { table_name: string; before: unknown; after: unknown }): DocumentEvent[] {
  const after = State.safeParse(row.after);
  if (!after.success || after.data.deletedAt) return [];
  if (row.table_name === 'document_versions') return ['document.version_added'];
  if (row.table_name !== 'documents') return [];
  const before = row.before === null || row.before === undefined ? null : State.safeParse(row.before);
  if (!before) return ['document.created'];
  return before.success && before.data.status !== after.data.status ? ['document.status_changed'] : [];
}

/** Zdarzenia dokumentu, na które odpowiada reguła (włączona, zdarzeniowa; zmiana z integracji — tylko z opcją). */
export function documentRuleEvents(rule: PluginRule, events: readonly DocumentEvent[], ctx: { fromIntegration?: boolean } = {}): DocumentEvent[] {
  if (!rule.enabled || rule.trigger.kind !== 'event') return [];
  if (ctx.fromIntegration && !rule.options.includeIntegrations) return [];
  const wanted = new Set<string>(rule.trigger.events);
  return events.filter((e) => wanted.has(e));
}

export const documentDeliveryId = (ruleId: string, documentId: string, outboxId: number): string => deliveryId(ruleId, `doc:${documentId}:${outboxId}`);

/** Link do dokumentu w aplikacji webowej (`/?doc=<id>` otwiera panel dokumentu). */
export const documentUrl = (appUrl: string, documentId: string): string => `${appUrl.replace(/\/+$/, '')}/?doc=${documentId}`;

/** Wynik `plugin_document_context` (camelCase). */
export const PluginDocumentData = z.object({
  id: z.string(),
  title: z.string(),
  kind: DocumentKind.catch('file'),
  status: DocumentStatus,
  number: z.string().nullable(),
  dueDate: z.string().nullable(),
  validUntil: z.string().nullable(),
  workspaceId: z.string(),
  workspace: z.string().nullable(),
  listId: z.string().nullable(),
  list: z.string().nullable(),
  version: z.object({ id: z.string(), name: z.string(), url: z.string().nullable(), uploadedAt: z.string() }).nullable(),
  deletedAt: z.string().nullable(),
});
export type PluginDocumentData = z.infer<typeof PluginDocumentData>;

export interface DocumentPayload {
  id: string;
  event: DocumentEvent;
  events: DocumentEvent[];
  sentAt: string;
  rule: { id: string; name: string } | null;
  document: {
    id: string;
    title: string;
    kind: PluginDocumentData['kind'];
    status: PluginDocumentData['status'];
    number: string | null;
    dueDate: string | null;
    validUntil: string | null;
    workspace: { id: string; name: string | null };
    project: { id: string; name: string | null } | null;
    /** Bieżąca wersja (plik — nazwa, link — adres); plik pobiera się z aplikacji. */
    version: { id: string; name: string; url: string | null; uploadedAt: string } | null;
    url: string;
  };
}

/** Ładunek webhooka dla zdarzenia dokumentu. */
export function documentPayload(input: { id: string; events: readonly DocumentEvent[]; sentAt: string; rule: { id: string; name: string } | null; document: PluginDocumentData; appUrl: string }): DocumentPayload {
  const d = input.document;
  return {
    id: input.id,
    event: input.events[0]!,
    events: [...input.events],
    sentAt: input.sentAt,
    rule: input.rule,
    document: {
      id: d.id,
      title: d.title,
      kind: d.kind,
      status: d.status,
      number: d.number,
      dueDate: d.dueDate,
      validUntil: d.validUntil,
      workspace: { id: d.workspaceId, name: d.workspace },
      project: d.listId ? { id: d.listId, name: d.list } : null,
      version: d.version,
      url: documentUrl(input.appUrl, d.id),
    },
  };
}
