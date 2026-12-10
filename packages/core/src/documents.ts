/**
 * Dokumenty projektu (SPECYFIKACJA M23, D23), etap D1: drzewo folderów przestrzeni z folderami
 * projektów, dokumenty, wersje i operacje na nich (z cofnięciem). Wspólne dla webu i telefonu.
 *
 * Folder główny projektu ma stałe id `projectFolderId(listId)` i powstaje leniwie — z pierwszym
 * dokumentem albo podfolderem (`ensureRootOps`); do tego czasu drzewo pokazuje go jako węzeł bez wiersza.
 * Nazwy folderu głównego nie zapisujemy: zawsze nazwa listy. `list_id` wierszy wylicza serwer
 * (lokalnie `packages/sync` `deriveScope`), więc operacje go nie ustawiają.
 */
import { attachmentView, linkName, storageFileName } from './attachments.ts';
import { addDays } from './dates.ts';
import { DRIVE_LINK_ICON, DRIVE_LINK_TYPE, driveLink, sameDriveFile, type DriveLink } from './drive-links.ts';
import { compareText } from './format.ts';
import { uuidv5, uuidv7 } from './ids.ts';
import type { AttachmentPreview, DocumentRelations, EmailMeta } from './schemas/model.ts';
import type { DocumentKind, DocumentStatus, LocalDate } from './schemas/primitives.ts';
import type { TaskOp } from './tasks.ts';

/** Najwięcej poziomów folderów (z folderem głównym) — `derive_doc_folder` w bazie. */
export const MAX_FOLDER_DEPTH = 8;
/** „Wygasające”: ważność kończy się w tylu dniach (albo już minęła). */
export const DOC_EXPIRING_DAYS = 30;

export const projectFolderId = (listId: string): string => uuidv5(`doc-root:${listId}`);

/** Ścieżka pliku wersji: `{user_id}/docs/{document_id}/{version_id}-{nazwa}` (reguły Storage, `can_upload_document`). */
export const documentFilePath = (userId: string, documentId: string, versionId: string, name: string): string =>
  `${userId}/docs/${documentId}/${versionId}-${storageFileName(name)}`;

// ── Wiersze ──────────────────────────────────────────────────────────────────────────────────

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));
const json = <T>(v: unknown): T | null => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string') return v as T;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
};

export interface DocFolder {
  id: string;
  workspaceId: string;
  parentId: string | null;
  /** Folder główny projektu: id listy. */
  rootListId: string | null;
  /** Projekt, do którego należy (wylicza serwer); `null` = folder przestrzeni. */
  listId: string | null;
  name: string | null;
  sortKey: string;
  deletedAt: string | null;
}

export interface DocItem {
  id: string;
  workspaceId: string;
  folderId: string;
  listId: string | null;
  kind: DocumentKind;
  title: string;
  number: string | null;
  status: DocumentStatus;
  dueDate: LocalDate | null;
  validUntil: LocalDate | null;
  descriptionMd: string | null;
  /** Relacje do innych dokumentów (D3: wątek maili, „zastępuje”, „wynika z”, „załącznik do”). */
  relations: DocumentRelations;
  /** Nagłówki maila (`kind = email`). */
  email: EmailMeta | null;
  /** Wyciąg treści maila (≤ 2 000 znaków). */
  excerpt: string | null;
  currentVersionId: string | null;
  sortKey: string;
  createdAt: string | null;
  updatedAt: string | null;
  createdBy: string | null;
  deletedAt: string | null;
}

export interface DocVersion {
  id: string;
  documentId: string;
  storagePath: string | null;
  url: string | null;
  preview: AttachmentPreview | null;
  name: string;
  mime: string | null;
  sizeBytes: number | null;
  sha256: string | null;
  note: string | null;
  uploadedAt: string;
  createdBy: string | null;
  deletedAt: string | null;
}

export const docFolderFromRow = (r: Row): DocFolder => ({
  id: String(r.id),
  workspaceId: String(r.scope_id),
  parentId: str(r.parent_id),
  rootListId: str(r.root_list_id),
  listId: str(r.list_id),
  name: str(r.name),
  sortKey: str(r.sort_key) ?? 'n',
  deletedAt: str(r.deleted_at),
});

export const documentFromRow = (r: Row): DocItem => ({
  id: String(r.id),
  workspaceId: String(r.scope_id),
  folderId: String(r.folder_id),
  listId: str(r.list_id),
  kind: (str(r.kind) ?? 'file') as DocumentKind,
  title: str(r.title) ?? '',
  number: str(r.number),
  status: (str(r.status) ?? 'draft') as DocumentStatus,
  dueDate: str(r.due_date) as LocalDate | null,
  validUntil: str(r.valid_until) as LocalDate | null,
  descriptionMd: str(r.description_md),
  relations: json<DocumentRelations>(r.relations) ?? [],
  email: json<EmailMeta>(r.email),
  excerpt: str(r.excerpt),
  currentVersionId: str(r.current_version_id),
  sortKey: str(r.sort_key) ?? 'n',
  createdAt: str(r.created_at),
  updatedAt: str(r.updated_at),
  createdBy: str(r.created_by),
  deletedAt: str(r.deleted_at),
});

export const documentVersionFromRow = (r: Row): DocVersion => ({
  id: String(r.id),
  documentId: String(r.document_id),
  storagePath: str(r.storage_path),
  url: str(r.url),
  preview: json<AttachmentPreview>(r.preview),
  name: str(r.name) ?? '',
  mime: str(r.mime),
  sizeBytes: num(r.size_bytes),
  sha256: str(r.sha256),
  note: str(r.note),
  uploadedAt: str(r.uploaded_at) ?? '',
  createdBy: str(r.created_by),
  deletedAt: str(r.deleted_at),
});

// ── Drzewo ───────────────────────────────────────────────────────────────────────────────────

/** Lista, która ma folder dokumentów (każda poza Inbox). */
export interface DocList {
  id: string;
  workspaceId: string;
  name: string;
  kind: 'inbox' | 'project' | 'list';
  sortKey: string;
  archivedAt?: string | null;
}

export interface FolderNode {
  /** Id folderu (dla projektu bez wiersza — `projectFolderId`). */
  id: string;
  /** Wiersz folderu; `null` = folder główny projektu, który jeszcze nie powstał. */
  folder: DocFolder | null;
  name: string;
  /** Projekt folderu (folder główny i jego podfoldery); `null` = folder przestrzeni. */
  listId: string | null;
  /** Folder główny projektu. */
  root: boolean;
  /** Projekt zarchiwizowany (folder główny w „Zarchiwizowane”). */
  archived: boolean;
  depth: number;
  parentId: string | null;
  children: FolderNode[];
  /** Dokumenty w folderze (bez podfolderów). */
  count: number;
  /** Dokumenty w folderze i podfolderach. */
  total: number;
}

const byName = (a: { name: string }, b: { name: string }) => compareText(a.name, b.name);

/**
 * Drzewo folderów przestrzeni: najpierw foldery projektów i list (w kolejności list), potem foldery
 * przestrzeni (alfabetycznie); podfoldery alfabetycznie. Usunięte foldery i dokumenty pominięte;
 * folder bez rodzica w drzewie (np. ukryty projekt) też.
 */
export function folderTree(workspaceId: string, folders: readonly DocFolder[], lists: readonly DocList[], documents: readonly DocItem[] = []): FolderNode[] {
  const live = folders.filter((f) => f.workspaceId === workspaceId && !f.deletedAt);
  const counts = new Map<string, number>();
  for (const d of documents) if (!d.deletedAt && d.workspaceId === workspaceId) counts.set(d.folderId, (counts.get(d.folderId) ?? 0) + 1);
  const childrenOf = new Map<string | null, DocFolder[]>();
  for (const f of live) {
    if (f.rootListId) continue;
    const list = childrenOf.get(f.parentId) ?? [];
    list.push(f);
    childrenOf.set(f.parentId, list);
  }
  const build = (folder: DocFolder | null, id: string, name: string, listId: string | null, root: boolean, archived: boolean, depth: number, parentId: string | null, seen: Set<string>): FolderNode => {
    seen.add(id);
    const children = (childrenOf.get(id) ?? [])
      .filter((f) => !seen.has(f.id))
      .map((f) => build(f, f.id, f.name ?? '', listId, false, archived, depth + 1, id, seen))
      .sort(byName);
    const count = counts.get(id) ?? 0;
    return { id, folder, name, listId, root, archived, depth, parentId, children, count, total: count + children.reduce((s, c) => s + c.total, 0) };
  };
  const seen = new Set<string>();
  const roots = new Map(live.filter((f) => f.rootListId).map((f) => [f.rootListId!, f]));
  const projects = lists
    .filter((l) => l.workspaceId === workspaceId && l.kind !== 'inbox')
    .sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : compareText(a.name, b.name)))
    .map((l) => build(roots.get(l.id) ?? null, roots.get(l.id)?.id ?? projectFolderId(l.id), l.name, l.id, true, !!l.archivedAt, 1, null, seen));
  const plain = (childrenOf.get(null) ?? []).map((f) => build(f, f.id, f.name ?? '', null, false, false, 1, null, seen)).sort(byName);
  return [...projects.filter((p) => !p.archived), ...plain, ...projects.filter((p) => p.archived)];
}

/** Wszystkie węzły drzewa w kolejności wyświetlania. */
export function flattenFolders(nodes: readonly FolderNode[]): FolderNode[] {
  return nodes.flatMap((n) => [n, ...flattenFolders(n.children)]);
}

export function findNode(nodes: readonly FolderNode[], id: string): FolderNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    const found = findNode(n.children, id);
    if (found) return found;
  }
  return null;
}

/** Ścieżka od najwyższego poziomu do folderu (okruszki). */
export function folderPath(nodes: readonly FolderNode[], id: string): FolderNode[] {
  for (const n of nodes) {
    if (n.id === id) return [n];
    const rest = folderPath(n.children, id);
    if (rest.length) return [n, ...rest];
  }
  return [];
}

/** Id folderu i wszystkich jego podfolderów (także usuniętych razem z nim — po `deletedAt`). */
export function folderSubtree(folders: readonly DocFolder[], id: string): DocFolder[] {
  const out: DocFolder[] = [];
  const queue = [id];
  const seen = new Set<string>();
  while (queue.length) {
    const cur = queue.shift()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    const f = folders.find((x) => x.id === cur);
    if (f) out.push(f);
    for (const child of folders) if (child.parentId === cur && !child.rootListId) queue.push(child.id);
  }
  return out;
}

// ── Operacje: foldery ────────────────────────────────────────────────────────────────────────

export interface DocOps {
  ops: TaskOp[];
  undo: TaskOp[];
}

/** Wiersz folderu głównego projektu, jeśli go jeszcze nie ma (przed pierwszym dokumentem / podfolderem). */
export function ensureRootOps(node: Pick<FolderNode, 'id' | 'folder' | 'root' | 'listId'>): TaskOp[] {
  if (!node.root || node.folder || !node.listId) return [];
  return [{ table: 'doc_folders', id: node.id, patch: { root_list_id: node.listId, sort_key: 'n' } }];
}

export function folderNameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'Podaj nazwę folderu.';
  if (trimmed.length > 120) return 'Nazwa folderu może mieć najwyżej 120 znaków.';
  return null;
}

/** Nowy folder w `parent` (węzeł drzewa) albo na najwyższym poziomie przestrzeni (`parent` = `null`). */
export function createFolderOps(input: { workspaceId: string; parent: FolderNode | null; name: string; id?: string }): DocOps & { id: string } {
  const id = input.id ?? uuidv7();
  const name = input.name.trim().slice(0, 120);
  if (input.parent && input.parent.depth >= MAX_FOLDER_DEPTH) throw new Error(`Najwyżej ${MAX_FOLDER_DEPTH} poziomów folderów.`);
  const ops: TaskOp[] = input.parent
    ? [...ensureRootOps(input.parent), { table: 'doc_folders', id, patch: { parent_id: input.parent.id, name, sort_key: 'n' } }]
    : [{ table: 'doc_folders', id, patch: { scope_id: input.workspaceId, parent_id: null, name, sort_key: 'n' } }];
  return { id, ops, undo: [{ table: 'doc_folders', id, patch: { deleted_at: new Date().toISOString() } }] };
}

export function renameFolderOps(folder: DocFolder, name: string): DocOps {
  if (folder.rootListId) throw new Error('Folder projektu ma nazwę projektu — zmień nazwę projektu.');
  return { ops: [{ table: 'doc_folders', id: folder.id, patch: { name: name.trim().slice(0, 120) } }], undo: [{ table: 'doc_folders', id: folder.id, patch: { name: folder.name } }] };
}

/** Dlaczego folderu nie da się przenieść do `target` (`null` = najwyższy poziom przestrzeni). */
export function moveFolderProblem(tree: readonly FolderNode[], folderId: string, target: FolderNode | null): string | null {
  const node = findNode(tree, folderId);
  if (!node?.folder) return 'Brak folderu.';
  if (node.root) return 'Folderu projektu nie da się przenieść.';
  if (target && (target.id === folderId || folderPath(tree, target.id).some((n) => n.id === folderId))) return 'Folder nie może trafić do samego siebie.';
  const height = (n: FolderNode): number => 1 + Math.max(0, ...n.children.map(height));
  if ((target?.depth ?? 0) + height(node) > MAX_FOLDER_DEPTH) return `Najwyżej ${MAX_FOLDER_DEPTH} poziomów folderów.`;
  if ((target?.id ?? null) === node.parentId) return 'Folder już tu jest.';
  return null;
}

export function moveFolderOps(folder: DocFolder, target: FolderNode | null): DocOps {
  const ops: TaskOp[] = target
    ? [...ensureRootOps(target), { table: 'doc_folders', id: folder.id, patch: { parent_id: target.id } }]
    : [{ table: 'doc_folders', id: folder.id, patch: { parent_id: null, scope_id: folder.workspaceId } }];
  return { ops, undo: [{ table: 'doc_folders', id: folder.id, patch: { parent_id: folder.parentId } }] };
}

/**
 * Folder do kosza z podfolderami i dokumentami (ten sam `deleted_at`, jak kaskada w bazie — lokalnie od
 * razu, bez czekania na synchronizację). Folderu projektu się nie usuwa (idzie do kosza z projektem).
 */
export function deleteFolderOps(folders: readonly DocFolder[], documents: readonly DocItem[], folderId: string, now = new Date()): DocOps {
  const subtree = folderSubtree(folders, folderId).filter((f) => !f.deletedAt);
  if (!subtree.length) return { ops: [], undo: [] };
  if (subtree[0]!.rootListId) throw new Error('Folder projektu trafia do kosza razem z projektem.');
  const at = now.toISOString();
  const ids = new Set(subtree.map((f) => f.id));
  const docs = documents.filter((d) => ids.has(d.folderId) && !d.deletedAt);
  return {
    ops: [
      ...docs.map((d): TaskOp => ({ table: 'documents', id: d.id, patch: { deleted_at: at } })),
      ...subtree.map((f): TaskOp => ({ table: 'doc_folders', id: f.id, patch: { deleted_at: at } })),
    ],
    undo: [
      ...subtree.map((f): TaskOp => ({ table: 'doc_folders', id: f.id, patch: { deleted_at: null } })),
      ...docs.map((d): TaskOp => ({ table: 'documents', id: d.id, patch: { deleted_at: null } })),
    ],
  };
}

// ── Operacje: dokumenty i wersje ─────────────────────────────────────────────────────────────

export function documentTitleProblem(title: string): string | null {
  const trimmed = title.trim();
  if (!trimmed) return 'Podaj nazwę dokumentu.';
  if (trimmed.length > 255) return 'Nazwa dokumentu może mieć najwyżej 255 znaków.';
  return null;
}

/** Tytuł z nazwy pliku (bez rozszerzenia). */
export function titleFromFileName(name: string): string {
  const dot = name.lastIndexOf('.');
  const base = (dot > 0 ? name.slice(0, dot) : name).replace(/[_]+/g, ' ').trim();
  return (base || name || 'Dokument').slice(0, 255);
}

export interface NewDocument {
  folder: FolderNode;
  kind: DocumentKind;
  title: string;
  status?: DocumentStatus;
  number?: string | null;
  dueDate?: LocalDate | null;
  descriptionMd?: string | null;
  id?: string;
}

/** Nowy dokument (bez wersji — plik dochodzi kolejką plików, link od razu `linkVersionOp`). */
export function createDocumentOps(input: NewDocument): DocOps & { id: string } {
  const id = input.id ?? uuidv7();
  const patch = {
    folder_id: input.folder.id,
    kind: input.kind,
    title: input.title.trim().slice(0, 255) || 'Dokument',
    status: input.status ?? 'draft',
    number: input.number?.trim() || null,
    due_date: input.dueDate ?? null,
    description_md: input.descriptionMd ?? null,
    sort_key: 'n',
    deleted_at: null,
  };
  return { id, ops: [...ensureRootOps(input.folder), { table: 'documents', id, patch }], undo: [{ table: 'documents', id, patch: { deleted_at: new Date().toISOString() } }] };
}

/** Zmiana pól dokumentu z cofnięciem (tylko zmienione pola). */
export function documentPatchOps(doc: DocItem, patch: Partial<Record<'title' | 'number' | 'status' | 'due_date' | 'valid_until' | 'description_md' | 'current_version_id', unknown>>): DocOps {
  const before: Record<string, unknown> = {
    title: doc.title,
    number: doc.number,
    status: doc.status,
    due_date: doc.dueDate,
    valid_until: doc.validUntil,
    description_md: doc.descriptionMd,
    current_version_id: doc.currentVersionId,
  };
  const changed = Object.fromEntries(Object.entries(patch).filter(([k, v]) => before[k] !== v));
  if (!Object.keys(changed).length) return { ops: [], undo: [] };
  return {
    ops: [{ table: 'documents', id: doc.id, patch: changed }],
    undo: [{ table: 'documents', id: doc.id, patch: Object.fromEntries(Object.keys(changed).map((k) => [k, before[k]])) }],
  };
}

export function moveDocumentsOps(docs: readonly DocItem[], target: FolderNode): DocOps {
  const moving = docs.filter((d) => d.folderId !== target.id);
  return {
    ops: moving.length ? [...ensureRootOps(target), ...moving.map((d): TaskOp => ({ table: 'documents', id: d.id, patch: { folder_id: target.id } }))] : [],
    undo: moving.map((d): TaskOp => ({ table: 'documents', id: d.id, patch: { folder_id: d.folderId } })),
  };
}

export function deleteDocumentsOps(docs: readonly DocItem[], now = new Date()): DocOps {
  const at = now.toISOString();
  return {
    ops: docs.map((d): TaskOp => ({ table: 'documents', id: d.id, patch: { deleted_at: at } })),
    undo: docs.map((d): TaskOp => ({ table: 'documents', id: d.id, patch: { deleted_at: null } })),
  };
}

/** Wiersz wersji-pliku po udanej wysyłce (kolejka plików). */
export function fileVersionPatch(input: { documentId: string; storagePath: string; name: string; mime: string | null; size: number; sha256?: string | null; uploadedAt: string; note?: string | null }): Record<string, unknown> {
  return {
    document_id: input.documentId,
    storage_path: input.storagePath,
    url: null,
    preview: null,
    name: input.name.trim().slice(0, 255) || 'plik',
    mime: input.mime ? input.mime.slice(0, 200) : null,
    size_bytes: input.size,
    sha256: input.sha256 ?? null,
    note: input.note?.trim() || null,
    uploaded_at: input.uploadedAt,
    deleted_at: null,
  };
}

export function linkVersionOp(documentId: string, url: string, now = new Date(), id: string = uuidv7()): TaskOp {
  return {
    table: 'document_versions',
    id,
    patch: { document_id: documentId, storage_path: null, url, preview: null, name: linkName(url), mime: null, size_bytes: null, sha256: null, note: null, uploaded_at: now.toISOString(), deleted_at: null },
  };
}

/** Węzeł folderu głównego projektu bez czytania drzewa (np. z panelu zadania); wiersz zakłada `ensureRootOps`. */
export function projectRootNode(list: Pick<DocList, 'id' | 'name'>, folder: DocFolder | null = null): FolderNode {
  return { id: projectFolderId(list.id), folder, name: list.name, listId: list.id, root: true, archived: false, depth: 1, parentId: null, children: [], count: 0, total: 0 };
}

/**
 * „Przenieś do dokumentów projektu”: plik załącznika staje się dokumentem w folderze głównym projektu
 * z jedną wersją wskazującą ten sam plik w Storage (bez kopii, R15), a załącznik idzie do kosza.
 */
export function attachmentToDocumentOps(
  attachment: { id: string; storagePath: string | null; name: string; mime: string | null; size: number | null; createdAt: string },
  list: Pick<DocList, 'id' | 'name' | 'kind'>,
  now = new Date(),
): DocOps & { id: string; versionId: string } {
  if (!attachment.storagePath) throw new Error('Do dokumentów przenosi się plik, nie link.');
  if (list.kind === 'inbox') throw new Error('Inbox nie ma dokumentów projektu.');
  const doc = createDocumentOps({ folder: projectRootNode(list), kind: 'file', title: titleFromFileName(attachment.name) });
  const versionId = uuidv7();
  const at = now.toISOString();
  const version = fileVersionPatch({ documentId: doc.id, storagePath: attachment.storagePath, name: attachment.name, mime: attachment.mime, size: attachment.size ?? 0, uploadedAt: attachment.createdAt || at });
  return {
    id: doc.id,
    versionId,
    ops: [...doc.ops, { table: 'document_versions', id: versionId, patch: version }, { table: 'attachments', id: attachment.id, patch: { deleted_at: at } }],
    undo: [{ table: 'attachments', id: attachment.id, patch: { deleted_at: null } }, { table: 'documents', id: doc.id, patch: { deleted_at: at } }],
  };
}

/** Wersje dokumentu od najstarszej (numer = pozycja + 1); usunięte pominięte. */
export function documentVersions(versions: readonly DocVersion[], documentId: string): DocVersion[] {
  return versions
    .filter((v) => v.documentId === documentId && !v.deletedAt)
    .sort((a, b) => (a.uploadedAt < b.uploadedAt ? -1 : a.uploadedAt > b.uploadedAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Bieżąca wersja: wskazana (`current_version_id`), a bez niej — najnowsza. */
export function currentVersion(doc: Pick<DocItem, 'id' | 'currentVersionId'>, versions: readonly DocVersion[]): DocVersion | null {
  const list = documentVersions(versions, doc.id);
  return (doc.currentVersionId && list.find((v) => v.id === doc.currentVersionId)) || list.at(-1) || null;
}

/** Wersja z tym samym plikiem (`sha256`) — „ten plik to już wersja N”. */
export function duplicateVersion(versions: readonly DocVersion[], documentId: string, sha256: string | null): { version: DocVersion; number: number } | null {
  if (!sha256) return null;
  const list = documentVersions(versions, documentId);
  const index = list.findIndex((v) => v.sha256 === sha256);
  return index < 0 ? null : { version: list[index]!, number: index + 1 };
}

/** Dokument „Gotowy” nie przyjmuje nowej wersji bez „Otwórz ponownie” (status wraca do „W przygotowaniu”). */
export const versionLocked = (doc: Pick<DocItem, 'status'>): boolean => doc.status === 'ready';

export const reopenDocumentOps = (doc: DocItem): DocOps => documentPatchOps(doc, { status: 'draft' });

/** SHA-256 pliku jako hex (Web Crypto — przeglądarka, Hermes z polyfillem, Deno). */
export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const documentView = (version: Pick<DocVersion, 'mime' | 'url'> | null) => (version?.url ? 'link' : attachmentView(version?.mime));

/** Link Dysku Google bieżącej wersji dokumentu-linku (G0) albo `null`. */
export function documentDriveLink(doc: Pick<DocItem, 'id' | 'kind' | 'currentVersionId'>, versions: readonly DocVersion[]): DriveLink | null {
  return doc.kind === 'link' ? driveLink(currentVersion(doc, versions)?.url) : null;
}

/** Linki Dysku dokumentów-linków (id dokumentu → link) — jedno przejście dla listy dokumentów. */
export function documentDriveLinks(docs: readonly DocItem[], versions: readonly DocVersion[]): Map<string, DriveLink> {
  const latest = new Map<string, DocVersion>();
  const byId = new Map<string, DocVersion>();
  for (const v of versions) {
    if (v.deletedAt) continue;
    byId.set(v.id, v);
    const prev = latest.get(v.documentId);
    // Ta sama kolejność co `documentVersions`: czas dodania, potem id.
    if (!prev || prev.uploadedAt < v.uploadedAt || (prev.uploadedAt === v.uploadedAt && prev.id < v.id)) latest.set(v.documentId, v);
  }
  const out = new Map<string, DriveLink>();
  for (const d of docs) {
    if (d.kind !== 'link') continue;
    const pinned = d.currentVersionId ? byId.get(d.currentVersionId) : undefined;
    const version = (pinned?.documentId === d.id ? pinned : undefined) ?? latest.get(d.id);
    const link = driveLink(version?.url);
    if (link) out.set(d.id, link);
  }
  return out;
}

/** Ikona dokumentu: rodzaj, a link Dysku — rodzaj pliku Google (📗 arkusz, 📘 dokument…). */
export function documentIcon(kind: DocumentKind, drive: DriveLink | null | undefined, icons: Record<DocumentKind, string>): string {
  return drive ? DRIVE_LINK_ICON[drive.type] : icons[kind];
}

/** Opis rodzaju dokumentu z uwzględnieniem linku Dysku („Arkusz Google”). */
export const documentKindLabel = (kind: DocumentKind, drive: DriveLink | null | undefined, labels: Record<DocumentKind, string>): string =>
  drive ? DRIVE_LINK_TYPE[drive.type] : labels[kind];

/** Nowa wersja-link powtarzająca bieżący plik Dysku (inny adres tego samego pliku) → komunikat, inaczej `null`. */
export function driveVersionProblem(doc: Pick<DocItem, 'id' | 'currentVersionId'>, versions: readonly DocVersion[], url: string): string | null {
  return sameDriveFile(currentVersion(doc, versions)?.url, url) ? 'To ten sam plik na Dysku Google co bieżąca wersja — zmiany w nim widać pod tym samym linkiem.' : null;
}

// ── Foldery inteligentne ─────────────────────────────────────────────────────────────────────

export type SmartFolder = 'missing' | 'draft' | 'review' | 'expiring' | 'workspace';

/** Dokumenty folderu inteligentnego (bez usuniętych), w kolejności nazwy. */
export function smartFolderDocs(kind: SmartFolder, docs: readonly DocItem[], today: LocalDate): DocItem[] {
  const limit = addDays(today, DOC_EXPIRING_DAYS);
  return docs
    .filter((d) => !d.deletedAt)
    .filter((d) =>
      kind === 'missing'
        ? d.status === 'required'
        : kind === 'draft' || kind === 'review'
          ? d.status === kind
          : kind === 'expiring'
            ? d.status !== 'obsolete' && d.validUntil !== null && d.validUntil <= limit
            : d.listId === null,
    )
    .sort((a, b) => compareText(a.title, b.title));
}

/** Dokumenty folderu (bez podfolderów), nieusunięte, po nazwie. */
export function folderDocs(docs: readonly DocItem[], folderId: string): DocItem[] {
  return docs.filter((d) => d.folderId === folderId && !d.deletedAt).sort((a, b) => compareText(a.title, b.title));
}

/** Wyszukiwanie po nazwie i sygnaturze (bez polskich znaków i wielkości liter). */
export function searchDocs(docs: readonly DocItem[], query: string): DocItem[] {
  const fold = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').toLowerCase();
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return docs
    .filter((d) => !d.deletedAt)
    .filter((d) => {
      const text = fold(`${d.title} ${d.number ?? ''}`);
      return words.every((w) => text.includes(w));
    })
    .sort((a, b) => compareText(a.title, b.title));
}
