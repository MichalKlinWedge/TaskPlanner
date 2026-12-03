"use client";

/**
 * Dokumenty w koszu (M23) — sekcja widoku „Kosz”: dokumenty usunięte w ostatnich 30 dniach, „Przywróć”
 * (razem z folderami, które też są w koszu; z „Cofnij”) i „Usuń na stałe” (`purge_documents` — z wersjami,
 * plikami, powiązaniami i historią; tylko z siecią, bez cofnięcia). Reguły w core `document-trash.ts`.
 */
import { canEditScope, docFolderFromRow, documentFromRow, documentPurgeErrorText, documentPurgeQuestion, restoreDocumentsOps, restoredFolderNames, trashedDocuments, trashSince, type DocItem } from "@taskplanner/core";
import { purgeDocuments, type TabStore } from "@taskplanner/sync";
import { useMemo, useState } from "react";

import { listEditable, type AppData } from "@/lib/app-data";
import { reportError } from "@/lib/error-log";
import { useLocalQuery } from "@/lib/local-store";
import { supabaseBrowser } from "@/lib/supabase-browser";

import { confirmDanger } from "./choice-dialog";
import { KIND_ICON as DOC_ICON } from "./document-panel";
import { useTaskActions } from "./task-item";
import { Button } from "./ui";

type Row = Record<string, string | number | null>;

export function DocumentTrash({ data, store }: { data: AppData; store: TabStore }) {
  const { run, notify } = useTaskActions();
  // Granica kosza liczona raz na wejście (dokument „sprzed 30 dni” nie znika w trakcie oglądania).
  const [since] = useState(() => trashSince(Date.now()));
  const docRows = useLocalQuery<Row>(store, "select * from documents where deleted_at is not null and deleted_at > ?", [since], ["documents"]).rows;
  const folderRows = useLocalQuery<Row>(store, "select * from doc_folders", [], ["doc_folders"]).rows;
  const folders = useMemo(() => folderRows.map(docFolderFromRow), [folderRows]);
  const docs = useMemo(() => trashedDocuments(docRows.map(documentFromRow)), [docRows]);
  const [busy, setBusy] = useState<string | null>(null);

  const editable = (d: DocItem) => (d.listId ? listEditable(data, d.listId) : canEditScope(data.workspaces.find((w) => w.id === d.workspaceId)?.role));
  const place = (d: DocItem) => {
    const folder = folders.find((f) => f.id === d.folderId);
    const list = data.lists.find((l) => l.id === (folder?.rootListId ?? d.listId));
    const space = data.workspaces.find((w) => w.id === d.workspaceId)?.name;
    return [space, folder?.rootListId ? list?.name : (folder?.name ?? list?.name)].filter(Boolean).join(" · ");
  };
  const restore = (d: DocItem) => {
    const made = restoreDocumentsOps([d], folders);
    const extra = restoredFolderNames(d, folders);
    void run(made.ops, { text: `Przywrócono „${d.title}”${extra.length ? ` z folderem ${extra.map((n) => `„${n}”`).join(" / ")}` : ""}`, undo: made.undo });
  };
  const purge = async (d: DocItem) => {
    const shared = (data.workspaces.find((w) => w.id === d.workspaceId)?.members ?? 1) > 1;
    const question = documentPurgeQuestion([d.title], shared);
    if (!(await confirmDanger({ title: question.title, message: question.text, confirm: "Usuń na stałe" }))) return;
    setBusy(d.id);
    try {
      await purgeDocuments(supabaseBrowser(), [d.id], { sync: () => store.sync(), onError: (e) => reportError("sync", e, { op: "purge_documents" }) });
      notify(`Usunięto na stałe „${d.title}”`);
    } catch (e) {
      notify(documentPurgeErrorText(e));
    } finally {
      setBusy(null);
    }
  };

  if (!docs.length) return null;
  return (
    <section className="mt-6" aria-label="Dokumenty w koszu" data-testid="doc-trash">
      <h2 className="mb-1 text-sm font-semibold">Dokumenty</h2>
      <ul className="divide-y divide-[var(--line)]">
        {docs.map((d) => (
          <li key={d.id} className="flex items-center gap-3 py-2 pl-2 text-sm" data-trashed-document={d.id}>
            <span aria-hidden>{DOC_ICON[d.kind]}</span>
            <span className="min-w-0 flex-1">
              <span className="block break-words">{d.title}</span>
              <span className="block text-xs text-[var(--muted)]">
                {place(d)} · usunięty {new Date(d.deletedAt!).toLocaleString("pl-PL", { dateStyle: "short", timeStyle: "short" })}
              </span>
            </span>
            <Button disabled={!editable(d)} onClick={() => restore(d)}>
              Przywróć
            </Button>
            <Button kind="danger" disabled={busy === d.id || !editable(d)} title="Tego nie da się cofnąć" onClick={() => void purge(d)}>
              {busy === d.id ? "Usuwanie…" : "Usuń na stałe"}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
