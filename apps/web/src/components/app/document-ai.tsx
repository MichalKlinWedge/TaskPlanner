"use client";

/**
 * AI przy mailu (M23, D5): „✨ Streść wątek” (streszczenie do przeczytania, „Wstaw do notatki” dopisuje je do
 * notatki dokumentu) i „✨ Zadania z maila” (propozycje do zaznaczenia — „Dodaj” zakłada zadania w projekcie maila
 * albo w Inboksie przestrzeni, każde „dotyczy” maila; z „Cofnij”). Tylko z kontem AI i siecią; nic nie zapisuje się
 * bez kliknięcia. Reguły w core `ai-mail.ts`.
 */
import { aiAccountReady, documentPatchOps, emailThread, mailRequest, mailTaskDrafts, mailTasksOps, plural, threadSummaryText, type DocItem, type MailTaskDraft } from "@taskplanner/core";
import { useState } from "react";

import { askMailTasks, askThreadSummary, useAiAccount } from "@/lib/ai";
import { listEditable } from "@/lib/app-data";
import type { DocumentsData } from "@/lib/documents";

import { useAppEnv } from "./app-env";
import { MarkdownPreview } from "./markdown-preview";
import { useTaskActions } from "./task-item";
import { Button } from "./ui";

export function MailAi({ doc, docs, editable }: { doc: DocItem; docs: DocumentsData; editable: boolean }) {
  const { store, data, today } = useAppEnv();
  const { run, notify } = useTaskActions();
  const account = useAiAccount(store);
  const [busy, setBusy] = useState<"summary" | "tasks" | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<(MailTaskDraft & { on: boolean })[] | null>(null);
  if (!aiAccountReady(account)) return null;

  const thread = emailThread(doc.id, docs.documents).map((t) => t.doc);
  const mails = thread.length ? thread : [doc];
  const target = doc.listId ? data.lists.find((l) => l.id === doc.listId) : data.lists.find((l) => l.kind === "inbox" && l.workspaceId === doc.workspaceId);
  const canAdd = !!target && listEditable(data, target.id);

  const summarize = async () => {
    const request = mailRequest(mails, account.id);
    if (!request) return;
    setBusy("summary");
    try {
      setSummary(threadSummaryText(await askThreadSummary(request)));
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const propose = async () => {
    // Zadania z tego maila (z wątkiem jako tłem: wcześniejsze maile przed nim).
    const upTo = mails.slice(0, Math.max(1, mails.findIndex((m) => m.id === doc.id) + 1));
    const request = mailRequest(upTo, account.id, today);
    if (!request) return;
    setBusy("tasks");
    try {
      const found = mailTaskDrafts(await askMailTasks(request), today);
      if (!found.length) notify("W mailu nie ma zadań do zrobienia.");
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
    void run(made.ops, { text: `Dodano ${plural(chosen.length, ["zadanie", "zadania", "zadań"])} do „${target.kind === "inbox" ? "Inbox" : target.name}”`, undo: made.undo });
    setDrafts(null);
  };
  const intoNote = () => {
    if (!summary) return;
    const next = doc.descriptionMd?.trim() ? `${doc.descriptionMd.trim()}\n\n${summary}` : summary;
    const ops = documentPatchOps(doc, { description_md: next });
    void run(ops.ops, { text: "Streszczenie w notatce", undo: ops.undo });
    setSummary(null);
  };

  return (
    <div className="mt-2 flex flex-col gap-2 border-t border-[var(--line)] pt-2" data-testid="mail-ai">
      <div className="flex flex-wrap gap-1">
        <Button className="px-2 py-1 text-xs" disabled={busy !== null} onClick={() => void summarize()} title="Streszczenie wątku przez Twój klucz AI (treść maili bez adresów e-mail)">
          {busy === "summary" ? "Streszczanie…" : mails.length > 1 ? "✨ Streść wątek" : "✨ Streść"}
        </Button>
        <Button className="px-2 py-1 text-xs" disabled={busy !== null || !canAdd} onClick={() => void propose()} title={canAdd ? "Propozycje zadań z tego maila — do zaznaczenia" : "Projekt maila jest tylko do podglądu"}>
          {busy === "tasks" ? "Szukanie zadań…" : "✨ Zadania z maila"}
        </Button>
      </div>
      {summary ? (
        <div className="rounded-md border border-[var(--line)] p-2" data-testid="mail-ai-summary">
          <MarkdownPreview markdown={summary} label="Streszczenie" />
          <div className="mt-1 flex gap-1">
            {editable ? (
              <Button className="px-2 py-0.5 text-xs" onClick={intoNote}>
                Wstaw do notatki
              </Button>
            ) : null}
            <Button className="px-2 py-0.5 text-xs" onClick={() => setSummary(null)}>
              Zamknij
            </Button>
          </div>
        </div>
      ) : null}
      {drafts ? (
        <div className="rounded-md border border-[var(--line)] p-2 text-sm" data-testid="mail-ai-tasks">
          <ul className="flex flex-col gap-1">
            {drafts.map((d, i) => (
              <li key={`${d.title}:${i}`}>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={d.on} onChange={() => setDrafts(drafts.map((x, j) => (j === i ? { ...x, on: !x.on } : x)))} />
                  <span className="flex-1">{d.title}</span>
                  {d.dueDate ? <span className="text-xs text-[var(--muted)]">{d.dueDate}</span> : null}
                </label>
              </li>
            ))}
          </ul>
          <div className="mt-1 flex gap-1">
            <Button className="px-2 py-0.5 text-xs" disabled={!drafts.some((d) => d.on)} onClick={add}>
              Dodaj zaznaczone
            </Button>
            <Button className="px-2 py-0.5 text-xs" onClick={() => setDrafts(null)}>
              Odrzuć
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
