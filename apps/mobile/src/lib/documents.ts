/**
 * Dokumenty projektu na telefonie (M23, etap D4): odczyt folderów / dokumentów / wersji z lokalnej bazy
 * (te same reguły co na webie — core `documents.ts`), uprawnienia (folder projektu jak lista, folder przestrzeni
 * jak rola), pliki wersji przez kolejkę plików (`lib/files.ts`, działa offline) i import maili `.eml`
 * (`postal-mime` — ta sama wersja co web i Edge Function; polskie kodowania dzięki `lib/text-decoder.ts`).
 */
import {
  canEditScope,
  docFolderFromRow,
  documentFromRow,
  documentVersionFromRow,
  emailDocumentOps,
  fileProblem,
  folderTree,
  sha256Hex,
  taskDocumentFromRow,
  type DocFolder,
  type DocItem,
  type DocVersion,
  type FolderNode,
  type ParsedMail,
  type TaskDocLink,
  type TaskOp,
} from '@taskplanner/core';
import type { SqlRow } from '@taskplanner/sync';
import { Directory, File, Paths } from 'expo-file-system';
import PostalMime from 'postal-mime';
import { useMemo } from 'react';

import { listEditable, type AppData } from './app-data';
import { addDocumentFile, localFile } from './files';
import { useLocalQuery } from './local-query';
import { localEngine, mutateMany } from './sync';

export interface DocsData {
  folders: DocFolder[];
  documents: DocItem[];
  versions: DocVersion[];
}

const EMPTY: DocsData = { folders: [], documents: [], versions: [] };

/** Foldery, dokumenty i wersje przestrzeni (`null` = wszystkich). */
export function useDocsData(workspaceId: string | null): DocsData {
  return (
    useLocalQuery(
      ['doc_folders', 'documents', 'document_versions'],
      async (engine) => {
        const where = workspaceId ? 'deleted_at is null and scope_id = ?' : 'deleted_at is null';
        const params = workspaceId ? [workspaceId] : [];
        const [folders, documents, versions] = await Promise.all([
          engine.db.all<SqlRow>(`select * from doc_folders where ${where}`, params),
          engine.db.all<SqlRow>(`select * from documents where ${where}`, params),
          engine.db.all<SqlRow>(`select * from document_versions where ${where}`, params),
        ]);
        return { folders: folders.map(docFolderFromRow), documents: documents.map(documentFromRow), versions: versions.map(documentVersionFromRow) };
      },
      [workspaceId],
    ) ?? EMPTY
  );
}

/** Listy w kształcie dla `folderTree` (foldery projektów). */
export const docLists = (data: AppData) => data.lists.map((l) => ({ id: l.id, workspaceId: l.workspaceId, name: l.name, kind: l.kind, sortKey: l.sortKey }));

/** Drzewo folderów przestrzeni. */
export function useFolderTree(data: AppData, workspaceId: string | null, docs: DocsData): FolderNode[] {
  return useMemo(() => (workspaceId ? folderTree(workspaceId, docs.folders, docLists(data), docs.documents) : []), [data, workspaceId, docs.folders, docs.documents]);
}

/** Czy wolno zmieniać folder / dokument: projekt jak lista (dostęp gości), folder przestrzeni jak rola. */
export function canEditDocs(data: AppData, workspaceId: string | null, listId: string | null): boolean {
  if (listId) return listEditable(data, listId);
  return canEditScope(data.workspaces.find((w) => w.id === workspaceId)?.role ?? null);
}

/** Powiązania zadania z dokumentami (z dokumentami, także spoza przestrzeni bieżącego widoku). */
export function useTaskDocuments(taskId: string): { link: TaskDocLink; doc: DocItem | null }[] {
  return (
    useLocalQuery(
      ['task_documents', 'documents'],
      async (engine) => {
        const links = (await engine.db.all<SqlRow>('select * from task_documents where task_id = ? and deleted_at is null', [taskId])).map(taskDocumentFromRow);
        if (!links.length) return [];
        const ids = links.map((l) => l.documentId);
        const docs = (await engine.db.all<SqlRow>(`select * from documents where id in (${ids.map(() => '?').join(', ')})`, ids)).map(documentFromRow);
        return links.map((link) => ({ link, doc: docs.find((d) => d.id === link.documentId && !d.deletedAt) ?? null }));
      },
      [taskId],
    ) ?? []
  );
}

/** Zadania powiązane z dokumentem (rola, tytuł zadania). */
export function useDocumentTasks(documentId: string): { link: TaskDocLink; title: string; status: string }[] {
  return (
    useLocalQuery(
      ['task_documents', 'tasks'],
      async (engine) => {
        const rows = await engine.db.all<SqlRow>(
          `select td.*, t.title as task_title, t.status as task_status from task_documents td join tasks t on t.id = td.task_id and t.deleted_at is null
            where td.document_id = ? and td.deleted_at is null`,
          [documentId],
        );
        return rows.map((r) => ({ link: taskDocumentFromRow(r), title: String(r.task_title), status: String(r.task_status) }));
      },
      [documentId],
    ) ?? []
  );
}

/** Wersja (plik) w aplikacji systemowej; link — w przeglądarce robi ekran. */
export async function previewVersion(v: Pick<DocVersion, 'id' | 'storagePath' | 'name' | 'mime'>): Promise<void> {
  const file = await localFile({ id: v.id, storagePath: v.storagePath });
  await file.preview({ mimeType: v.mime ?? undefined, title: v.name });
}

/** Cały mail z pliku wersji (podgląd treści). */
export async function readEmail(v: Pick<DocVersion, 'id' | 'storagePath'>): Promise<ParsedMail> {
  const file = await localFile({ id: v.id, storagePath: v.storagePath });
  return (await PostalMime.parse(await file.bytes())) as ParsedMail;
}

export const isEmailFile = (f: { name?: string | null; mime?: string | null }) => /\.eml$/i.test(f.name ?? '') || f.mime === 'message/rfc822';

export interface EmailImportResult {
  added: string[];
  skipped: number;
  problems: string[];
  undo: TaskOp[];
}

const partsDir = () => new Directory(Paths.cache, 'eml-parts');

/**
 * Maile `.eml` → dokumenty w folderze (core `emailDocumentOps`): jeden zapis w bazie, potem pliki do kolejki
 * (`.eml` i załączniki jako wersje). Mail, który już jest (to samo id z Message-ID), jest pomijany; mail z kosza
 * wraca bez ponownego dodawania plików.
 */
export async function importEmails(sources: readonly { uri: string; name: string }[], folder: FolderNode, workspaceId: string): Promise<EmailImportResult> {
  const engine = await localEngine();
  const result: EmailImportResult = { added: [], skipped: 0, problems: [], undo: [] };
  const ops: TaskOp[] = [];
  const files: { documentId: string; uri: string; name: string; mime: string }[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    const bytes = await new File(source.uri).bytes();
    const sha256 = await sha256Hex(bytes);
    let mail: ParsedMail;
    try {
      mail = (await PostalMime.parse(bytes)) as ParsedMail;
    } catch {
      result.problems.push(`„${source.name}” nie jest poprawnym mailem.`);
      continue;
    }
    const made = emailDocumentOps(mail, { folder, workspaceId, file: { name: source.name, sha256 } });
    const [existing] = seen.has(made.id) ? [{ deleted_at: null }] : await engine.db.all<{ deleted_at: string | null }>('select deleted_at from documents where id = ?', [made.id]);
    if (existing && !existing.deleted_at) {
      result.skipped++;
      continue;
    }
    seen.add(made.id);
    ops.push(...made.ops);
    result.undo.push(...made.undo);
    result.added.push(made.id);
    for (const f of made.files) {
      const [has] = await engine.db.all<{ n: number }>('select count(*) as n from document_versions where document_id = ? and deleted_at is null', [f.documentId]);
      if (Number(has?.n ?? 0) > 0) continue;
      if (f.part === null) {
        files.push({ documentId: f.documentId, uri: source.uri, name: f.name, mime: f.mime });
        continue;
      }
      const content = mail.attachments?.[f.part]?.content;
      const data = typeof content === 'string' ? new TextEncoder().encode(content) : content instanceof Uint8Array ? content : content ? new Uint8Array(content) : new Uint8Array(0);
      const problem = fileProblem({ name: f.name, mime: f.mime, size: data.byteLength });
      if (problem) {
        result.problems.push(problem);
        continue;
      }
      const dir = partsDir();
      if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
      const tmp = new File(dir, `${f.documentId}`);
      if (tmp.exists) tmp.delete();
      await tmp.write(data);
      files.push({ documentId: f.documentId, uri: tmp.uri, name: f.name, mime: f.mime });
    }
  }
  if (!ops.length) return result;
  await mutateMany([...new Map(ops.map((o) => [`${o.table}:${o.id}`, o])).values()]);
  for (const f of files) await addDocumentFile(f.documentId, { uri: f.uri, name: f.name, mime: f.mime });
  return result;
}
