"use client";

/**
 * Dokumenty projektu (M23, D1) z lokalnej bazy: foldery, dokumenty i wersje przestrzeni — ponownie
 * po każdej zmianie tych tabel. Logika drzewa i operacji jest w `@taskplanner/core` `documents.ts`.
 */
import { docFolderFromRow, documentFromRow, documentVersionFromRow, type DocFolder, type DocItem, type DocVersion } from "@taskplanner/core";
import type { TabStore } from "@taskplanner/sync";
import { useMemo } from "react";

import { useLocalQuery } from "./local-store";

export interface DocumentsData {
  folders: DocFolder[];
  documents: DocItem[];
  versions: DocVersion[];
}

type Row = Record<string, string | number | null>;

export function useDocuments(store: TabStore | null, workspaceId: string | null): DocumentsData {
  const params = [workspaceId ?? ""];
  const folders = useLocalQuery<Row>(store, "select * from doc_folders where deleted_at is null and scope_id = ?", params, ["doc_folders"]);
  const documents = useLocalQuery<Row>(store, "select * from documents where deleted_at is null and scope_id = ?", params, ["documents"]);
  const versions = useLocalQuery<Row>(store, "select * from document_versions where deleted_at is null and scope_id = ?", params, ["document_versions"]);
  return useMemo(
    () => ({
      folders: folders.rows.map(docFolderFromRow),
      documents: documents.rows.map(documentFromRow),
      versions: versions.rows.map(documentVersionFromRow),
    }),
    [folders.rows, documents.rows, versions.rows],
  );
}
