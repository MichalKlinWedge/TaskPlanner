/**
 * Eksport dokumentów projektu (M23, D5): „Rejestr dokumentów” jako arkusz XLSX (folder, nazwa, sygnatura,
 * status, wersja, termin, ważność, zadania) i ZIP folderu — bieżące wersje plików w podfolderach jak w drzewie.
 * Odczyt plików i zapis robi aplikacja (Storage / kolejka), tu tylko kształt danych.
 */
import { currentVersion, documentVersions, folderPath, type DocItem, type DocVersion, type FolderNode } from './documents.ts';
import { compareText } from './format.ts';
import { DOCUMENT_KIND, DOCUMENT_STATUS, TASK_DOCUMENT_ROLE } from './labels.ts';
import type { LocalDate } from './schemas/primitives.ts';
import type { TaskDocLink } from './task-documents.ts';
import type { XlsxCell, XlsxSheet } from './xlsx.ts';

export interface DocumentRegisterInput {
  documents: readonly DocItem[];
  versions: readonly DocVersion[];
  tree: readonly FolderNode[];
  /** Powiązania z zadaniami i tytuły zadań (tylko widoczne). */
  links?: readonly TaskDocLink[];
  taskTitles?: ReadonlyMap<string, string>;
  /** Nazwy współpracowników (odpowiedzialny). */
  people?: ReadonlyMap<string, string>;
}

const pathText = (tree: readonly FolderNode[], folderId: string) =>
  folderPath(tree, folderId)
    .map((n) => n.name)
    .join(' / ');

/** Arkusz „Rejestr dokumentów”: jeden wiersz na dokument (bez usuniętych), po folderze i nazwie. */
export function documentRegisterSheet(input: DocumentRegisterInput): XlsxSheet {
  const docs = input.documents
    .filter((d) => !d.deletedAt)
    .map((d) => ({ d, path: pathText(input.tree, d.folderId) }))
    .sort((a, b) => compareText(a.path, b.path) || compareText(a.d.title, b.d.title));
  const rows: XlsxCell[][] = docs.map(({ d, path }) => {
    const versions = documentVersions(input.versions, d.id);
    const current = currentVersion(d, input.versions);
    const tasks = (input.links ?? [])
      .filter((l) => l.documentId === d.id && !l.deletedAt && input.taskTitles?.has(l.taskId))
      .map((l) => `${TASK_DOCUMENT_ROLE[l.role].label.toLowerCase()}: ${input.taskTitles!.get(l.taskId)}`);
    return [
      path,
      d.title,
      d.number ?? '',
      DOCUMENT_KIND[d.kind],
      DOCUMENT_STATUS[d.status],
      versions.length ? `v${versions.findIndex((v) => v.id === current?.id) + 1} z ${versions.length}` : '',
      current?.name ?? '',
      d.dueDate ? { date: d.dueDate } : null,
      d.validUntil ? { date: d.validUntil } : null,
      d.email?.from ?? '',
      d.email?.date ? { date: d.email.date.slice(0, 10) as LocalDate } : null,
      tasks.join('; '),
    ];
  });
  return {
    name: 'Rejestr dokumentów',
    columns: [
      { header: 'Folder', width: 28 },
      { header: 'Dokument', width: 40 },
      { header: 'Sygnatura', width: 14 },
      { header: 'Rodzaj', width: 9 },
      { header: 'Status', width: 15 },
      { header: 'Wersja', width: 9 },
      { header: 'Plik', width: 28 },
      { header: 'Termin', width: 11 },
      { header: 'Ważny do', width: 11 },
      { header: 'Nadawca', width: 26 },
      { header: 'Data maila', width: 11 },
      { header: 'Zadania', width: 40 },
    ],
    rows,
  };
}

/** Plik do ZIP-a folderu: ścieżka w archiwum i wersja do pobrania. */
export interface FolderZipEntry {
  path: string;
  version: DocVersion;
}

const safe = (name: string) => name.replace(/[\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+/, '_').trim().slice(0, 120) || 'plik';

/**
 * Pliki folderu `folderId` z podfolderami: bieżąca wersja każdego dokumentu z plikiem, w ścieżkach jak w drzewie
 * (względem folderu); te same nazwy w jednym folderze dostają „ (2)”, „ (3)”. Linki i notatki pominięte.
 */
export function folderZipEntries(tree: readonly FolderNode[], folderId: string, documents: readonly DocItem[], versions: readonly DocVersion[]): FolderZipEntry[] {
  const root = folderPath(tree, folderId).at(-1);
  if (!root) return [];
  const out: FolderZipEntry[] = [];
  const walk = (node: FolderNode, prefix: string) => {
    const used = new Set<string>();
    const unique = (name: string) => {
      const dot = name.lastIndexOf('.');
      const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
      let candidate = name;
      for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${base} (${n})${ext}`;
      used.add(candidate.toLowerCase());
      return candidate;
    };
    for (const child of node.children) used.add(safe(child.name).toLowerCase());
    for (const d of documents.filter((x) => x.folderId === node.id && !x.deletedAt).sort((a, b) => compareText(a.title, b.title))) {
      const v = currentVersion(d, versions);
      if (!v?.storagePath) continue;
      out.push({ path: `${prefix}${unique(safe(v.name))}`, version: v });
    }
    for (const child of node.children) walk(child, `${prefix}${safe(child.name)}/`);
  };
  walk(root, '');
  return out;
}
