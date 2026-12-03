/**
 * AI przy mailu na telefonie (M23, D5 — jak `document-ai.tsx` na webie): „✨ Streść wątek” (streszczenie, „Wstaw do
 * notatki”) i „✨ Zadania z maila” (propozycje do zaznaczenia, „Dodaj” = zadania w projekcie maila albo w Inboksie
 * przestrzeni, każde „dotyczy” maila, z „Cofnij”). Tylko z kontem AI i siecią; nic nie zapisuje się bez dotknięcia.
 */
import { aiAccountReady, documentPatchOps, emailThread, mailRequest, mailTaskDrafts, mailTasksOps, plural, threadSummaryText, type DocItem, type MailTaskDraft } from '@taskplanner/core';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { askMailTasks, askThreadSummary, useAiAccount } from '@/lib/ai';
import { listEditable, useView } from '@/lib/app-data';
import type { DocsData } from '@/lib/documents';

import { useTaskActions } from './actions';
import { MarkdownView } from './markdown-view';
import { Button, Row, usePalette } from './ui';

export function MailAi({ doc, docs, editable }: { doc: DocItem; docs: DocsData; editable: boolean }) {
  const p = usePalette();
  const { data, today } = useView();
  const { run, notify } = useTaskActions();
  const account = useAiAccount();
  const [busy, setBusy] = useState<'summary' | 'tasks' | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<(MailTaskDraft & { on: boolean })[] | null>(null);
  if (!aiAccountReady(account)) return null;

  const thread = emailThread(doc.id, docs.documents).map((t) => t.doc);
  const mails = thread.length ? thread : [doc];
  const target = doc.listId ? data.lists.find((l) => l.id === doc.listId) : data.lists.find((l) => l.kind === 'inbox' && l.workspaceId === doc.workspaceId);
  const canAdd = !!target && listEditable(data, target.id);

  const summarize = async () => {
    const request = mailRequest(mails, account.id);
    if (!request) return;
    setBusy('summary');
    try {
      setSummary(threadSummaryText(await askThreadSummary(request)));
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const propose = async () => {
    const upTo = mails.slice(0, Math.max(1, mails.findIndex((m) => m.id === doc.id) + 1));
    const request = mailRequest(upTo, account.id, today);
    if (!request) return;
    setBusy('tasks');
    try {
      const found = mailTaskDrafts(await askMailTasks(request), today);
      if (!found.length) notify('W mailu nie ma zadań do zrobienia.');
      setDrafts(found.length ? found.map((d) => ({ ...d, on: true })) : null);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const add = () => {
    if (!drafts || !target) return;
    const chosen = drafts.filter((d) => d.on);
    if (!chosen.length) return;
    const last = data.tasks.filter((t) => t.listId === target.id && !t.parentId).reduce<string | undefined>((max, t) => (!max || t.sortKey > max ? t.sortKey : max), undefined);
    const made = mailTasksOps(chosen, { listId: target.id, documentId: doc.id, lastSortKey: last });
    void run(made.ops, { text: `Dodano ${plural(chosen.length, ['zadanie', 'zadania', 'zadań'])} do „${target.kind === 'inbox' ? 'Inbox' : target.name}”`, undo: made.undo });
    setDrafts(null);
  };
  const intoNote = () => {
    if (!summary) return;
    const next = doc.descriptionMd?.trim() ? `${doc.descriptionMd.trim()}\n\n${summary}` : summary;
    const ops = documentPatchOps(doc, { description_md: next });
    void run(ops.ops, { text: 'Streszczenie w notatce', undo: ops.undo });
    setSummary(null);
  };

  return (
    <View style={{ gap: 8, borderTopWidth: 1, borderColor: p.border, paddingTop: 8 }}>
      <Row>
        <Button kind="secondary" title={busy === 'summary' ? 'Streszczanie…' : mails.length > 1 ? '✨ Streść wątek' : '✨ Streść'} disabled={busy !== null} onPress={() => void summarize()} />
        <Button kind="secondary" title={busy === 'tasks' ? 'Szukanie zadań…' : '✨ Zadania z maila'} disabled={busy !== null || !canAdd} onPress={() => void propose()} />
      </Row>
      {summary ? (
        <View style={{ gap: 6, borderWidth: 1, borderColor: p.border, borderRadius: 8, padding: 8 }}>
          <MarkdownView source={summary} />
          <Row>
            {editable ? <Button kind="secondary" title="Wstaw do notatki" onPress={intoNote} /> : null}
            <Button kind="secondary" title="Zamknij" onPress={() => setSummary(null)} />
          </Row>
        </View>
      ) : null}
      {drafts ? (
        <View style={{ gap: 4, borderWidth: 1, borderColor: p.border, borderRadius: 8, padding: 8 }}>
          {drafts.map((d, i) => (
            <Pressable
              key={`${d.title}:${i}`}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: d.on }}
              onPress={() => setDrafts(drafts.map((x, j) => (j === i ? { ...x, on: !x.on } : x)))}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}
            >
              <Text style={{ color: d.on ? p.accent : p.muted, fontSize: 18 }}>{d.on ? '☑' : '☐'}</Text>
              <Text style={{ color: p.fg, fontSize: 14, flex: 1 }}>{d.title}</Text>
              {d.dueDate ? <Text style={{ color: p.muted, fontSize: 12 }}>{d.dueDate}</Text> : null}
            </Pressable>
          ))}
          <Row>
            <Button title="Dodaj zaznaczone" disabled={!drafts.some((d) => d.on)} onPress={add} />
            <Button kind="secondary" title="Odrzuć" onPress={() => setDrafts(null)} />
          </Row>
        </View>
      ) : null}
    </View>
  );
}
