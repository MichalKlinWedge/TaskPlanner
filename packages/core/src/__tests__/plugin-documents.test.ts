/** Zdarzenia dokumentów w regułach integracji (M21 × M23, D5): kolejka → zdarzenia, dopasowanie reguły, ładunek. */
import { describe, expect, it } from 'vitest';

import { documentOutboxEvents, documentPayload, documentRuleEvents, isDocumentEvent } from '../plugins/documents.ts';
import type { PluginRule } from '../plugins/rules.ts';

const state = (status: string, extra: Record<string, unknown> = {}) => ({ status, title: 'Protokół', kind: 'file', deletedAt: null, ...extra });
const rule = (patch: Partial<PluginRule> = {}): PluginRule => ({
  id: '01900000-0000-7000-8000-0000000000e1',
  name: 'Dokumenty',
  connectionId: '01900000-0000-7000-8000-0000000000c1',
  enabled: true,
  trigger: { kind: 'event', events: ['document.status_changed', 'document.version_added'] },
  action: {},
  options: {},
  sortKey: 'n',
  ...patch,
});

describe('zdarzenia dokumentów', () => {
  it('z wiersza kolejki', () => {
    expect(documentOutboxEvents({ table_name: 'documents', before: null, after: state('draft') })).toEqual(['document.created']);
    expect(documentOutboxEvents({ table_name: 'documents', before: state('draft'), after: state('ready') })).toEqual(['document.status_changed']);
    expect(documentOutboxEvents({ table_name: 'documents', before: state('ready'), after: state('ready') })).toEqual([]);
    expect(documentOutboxEvents({ table_name: 'document_versions', before: null, after: state('draft') })).toEqual(['document.version_added']);
    expect(documentOutboxEvents({ table_name: 'tasks', before: null, after: state('draft') })).toEqual([]);
    expect(documentOutboxEvents({ table_name: 'documents', before: null, after: state('draft', { deletedAt: '2026-12-01T00:00:00Z' }) })).toEqual([]);
    expect(isDocumentEvent('document.created') && !isDocumentEvent('task.created')).toBe(true);
  });

  it('reguła: wspólne zdarzenia, wyłączona — nic, integracja — tylko z opcją', () => {
    expect(documentRuleEvents(rule(), ['document.created', 'document.status_changed'])).toEqual(['document.status_changed']);
    expect(documentRuleEvents(rule({ enabled: false }), ['document.status_changed'])).toEqual([]);
    expect(documentRuleEvents(rule(), ['document.status_changed'], { fromIntegration: true })).toEqual([]);
    expect(documentRuleEvents(rule({ options: { includeIntegrations: true } }), ['document.status_changed'], { fromIntegration: true })).toEqual(['document.status_changed']);
  });

  it('ładunek z linkiem do dokumentu i projektem', () => {
    const payload = documentPayload({
      id: 'd1',
      events: ['document.status_changed'],
      sentAt: '2026-12-03T10:00:00.000Z',
      rule: { id: 'r', name: 'Dokumenty' },
      appUrl: 'https://app.example/',
      document: {
        id: 'doc', title: 'Protokół', kind: 'file', status: 'ready', number: 'P/1', dueDate: null, validUntil: null, workspaceId: 'w', workspace: 'Praca',
        listId: 'l', list: 'Budowa', version: { id: 'v', name: 'p.pdf', url: null, uploadedAt: '2026-12-02T10:00:00Z' }, deletedAt: null,
      },
    });
    expect(payload).toMatchObject({ event: 'document.status_changed', document: { url: 'https://app.example/?doc=doc', project: { id: 'l', name: 'Budowa' }, workspace: { id: 'w', name: 'Praca' }, status: 'ready' } });
  });
});
