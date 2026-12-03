"use client";

/**
 * Eksport z widoku „Dokumenty” (M23, D5): „Rejestr XLSX” (dokumenty folderu z podfolderami, folderu
 * inteligentnego, wyników wyszukiwania albo całej przestrzeni — core `documentRegisterSheet`) i „ZIP” folderu
 * (bieżące wersje plików w podfolderach — core `folderZipEntries`, `zipStored`). Pliki z pamięci podręcznej
 * albo Storage; brak sieci = tylko te, które były już pobrane.
 */
import { exportFileName, flattenFolders, folderZipEntries, plural, taskDocumentFromRow, xlsxWorkbook, XLSX_MIME, zipStored, documentRegisterSheet, type DocItem, type FolderNode } from "@taskplanner/core";
import { useMemo, useState } from "react";

import type { DocumentsData } from "@/lib/documents";
import { useLocalQuery } from "@/lib/local-store";

import { useAppEnv } from "./app-env";
import { useAttachments } from "./attachments";
import { downloadBlob } from "./export";
import { useTaskActions } from "./task-item";
import { Button } from "./ui";

type Row = Record<string, string | number | null>;

export function DocumentExportButtons({ docs, tree, node, shown, title, workspaceId }: { docs: DocumentsData; tree: readonly FolderNode[]; node: FolderNode | null; shown: readonly DocItem[] | null; title: string; workspaceId: string }) {
  const { store, data, today } = useAppEnv();
  const { notify } = useTaskActions();
  const attachments = useAttachments();
  const [busy, setBusy] = useState(false);
  const linkRows = useLocalQuery<Row>(store, "select * from task_documents where deleted_at is null and scope_id = ?", [workspaceId], ["task_documents"]).rows;
  const taskTitles = useMemo(() => new Map(data.tasks.map((t) => [t.id, t.title])), [data.tasks]);

  /** Dokumenty rejestru: folder z podfolderami, a bez folderu — to, co widać (albo cała przestrzeń). */
  const registerDocs = () => {
    if (node) {
      const ids = new Set(flattenFolders([node]).map((n) => n.id));
      return docs.documents.filter((d) => ids.has(d.folderId));
    }
    return shown ?? docs.documents;
  };

  const register = () => {
    const sheet = documentRegisterSheet({ documents: registerDocs(), versions: docs.versions, tree, links: linkRows.map(taskDocumentFromRow), taskTitles });
    if (!sheet.rows.length) return notify("Brak dokumentów do rejestru.");
    downloadBlob(exportFileName(`Rejestr dokumentów ${title}`, today), new Blob([xlsxWorkbook([sheet])], { type: XLSX_MIME }));
  };

  const zip = async () => {
    if (!node) return;
    const entries = folderZipEntries(tree, node.id, docs.documents, docs.versions);
    if (!entries.length) return notify("W folderze nie ma plików (linki i notatki nie trafiają do ZIP-a).");
    setBusy(true);
    const files: { name: string; data: Uint8Array }[] = [];
    const missing: string[] = [];
    try {
      for (const e of entries) {
        try {
          files.push({ name: e.path, data: new Uint8Array(await (await attachments.readFile(e.version.storagePath!)).arrayBuffer()) });
        } catch {
          missing.push(e.path);
        }
      }
      if (files.length) downloadBlob(exportFileName(node.name, today, "zip"), new Blob([zipStored(files)], { type: "application/zip" }));
      notify(
        missing.length
          ? `ZIP bez ${plural(missing.length, ["pliku", "plików", "plików"])} (niepobrane offline albo niedostępne): ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? "…" : ""}`
          : `ZIP: ${plural(files.length, ["plik", "pliki", "plików"])}`,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap gap-1">
      <Button className="px-2 py-1 text-xs" onClick={register} title="Arkusz XLSX: folder, nazwa, sygnatura, status, wersja, termin, ważność, zadania" data-testid="doc-register">
        ⬇ Rejestr XLSX
      </Button>
      {node ? (
        <Button className="px-2 py-1 text-xs" disabled={busy} onClick={() => void zip()} title="Bieżące wersje plików folderu i podfolderów" data-testid="doc-zip">
          {busy ? "Pakowanie…" : "⬇ ZIP"}
        </Button>
      ) : null}
    </div>
  );
}
