/**
 * Listy i projekty (M2): zmiana rodzaju, przeniesienie do innej przestrzeni (v1.x). Status i daty mają tylko projekty (`ListRow`), więc lista
 * z projektu je traci, a projekt z listy zaczyna jako aktywny.
 */
import { plural } from './format.ts';
import type { GuestAccess, ListKind, ProjectStatus } from './schemas/primitives.ts';
import type { ScopeRole } from './sharing.ts';
import { keyBetween } from './sort-key.ts';
import type { TaskOp } from './tasks.ts';

export interface ListKindPatch {
  kind: Exclude<ListKind, 'inbox'>;
  project_status?: ProjectStatus | null;
  start_date?: null;
  end_date?: null;
}

/** Pola listy po zmianie rodzaju; bez zmiany — pusty obiekt. */
export function listKindPatch(list: { kind: ListKind; projectStatus: ProjectStatus | null }, kind: Exclude<ListKind, 'inbox'>): ListKindPatch | Record<string, never> {
  if (list.kind === 'inbox') throw new Error('Inbox ma stały rodzaj.');
  if (list.kind === kind) return {};
  return kind === 'list' ? { kind, project_status: null, start_date: null, end_date: null } : { kind, project_status: list.projectStatus ?? 'active' };
}

// ── Przeniesienie do innej przestrzeni (v1.x, migracja `*_v1x_list_move.sql`) ────────────────

export interface MovableList {
  id: string;
  name: string;
  kind: ListKind;
  workspaceId: string;
  sortKey: string;
  /** `lists.guest_access`; `null` = jeszcze niezsynchronizowana (domyślnie `edit`). */
  guestAccess: GuestAccess | null;
}

export interface MoveWorkspace {
  id: string;
  name: string;
  /** Rola z ostatniej synchronizacji; `null` = jeszcze nieznana (jak właściciel). */
  role: ScopeRole | null;
  archivedAt?: string | null;
}

const isOwner = (role: ScopeRole | null | undefined) => !role || role === 'owner';

/**
 * Czy listę wolno przenieść: nie Inbox (jeden na przestrzeń) i tylko właściciel przestrzeni źródłowej —
 * przeniesienie zabiera listę wszystkim jej członkom.
 */
export const canMoveList = (list: Pick<MovableList, 'kind'>, sourceRole: ScopeRole | null | undefined): boolean => list.kind !== 'inbox' && isOwner(sourceRole);

/**
 * Przestrzenie, do których listę da się przenieść: inne, niezarchiwizowane, z prawem zapisu. Jako
 * edytor (nie właściciel) przestrzeni docelowej — tylko lista z edycją dla gości (jak `stamp_row`).
 */
export function listMoveTargets<W extends MoveWorkspace>(list: MovableList, workspaces: readonly W[]): W[] {
  return workspaces.filter(
    (w) => w.id !== list.workspaceId && !w.archivedAt && w.role !== 'viewer' && (isOwner(w.role) || (list.guestAccess ?? 'edit') === 'edit'),
  );
}

/**
 * Zmiana zakresu listy na końcu list przestrzeni docelowej (`targetSortKeys` — klucze jej list poza
 * Inboxem); zadania i ich wiersze przepisuje serwer (`cascade_list`), lokalnie silnik synchronizacji.
 */
export function moveListOps(list: MovableList, targetId: string, targetSortKeys: readonly string[]): { ops: TaskOp[]; undo: TaskOp[] } {
  if (list.kind === 'inbox') throw new Error('Inboxu nie da się przenieść.');
  if (list.workspaceId === targetId) return { ops: [], undo: [] };
  const last = [...targetSortKeys].sort().at(-1);
  return {
    ops: [{ table: 'lists', id: list.id, patch: { scope_id: targetId, sort_key: keyBetween(last ?? 'a') } }],
    undo: [{ table: 'lists', id: list.id, patch: { scope_id: list.workspaceId, sort_key: list.sortKey } }],
  };
}

export interface ListMoveImpact {
  /** Nieusunięte zadania listy (z podzadaniami). */
  tasks: number;
  /** Zależności z zadaniami spoza listy — serwer je usuwa (zależność nie łączy dwóch przestrzeni). */
  dependencies: number;
  /** Przestrzeń źródłowa ma innych członków (stracą wgląd, jeśli nie należą do docelowej). */
  shared: boolean;
}

/** Pytanie przed przeniesieniem. */
export function moveListQuestion(list: Pick<MovableList, 'name' | 'kind'>, source: string, target: string, impact: ListMoveImpact): string {
  const what = list.kind === 'project' ? 'projekt' : 'listę';
  const parts = [`Przenieść ${what} „${list.name}” z przestrzeni „${source}” do „${target}”?`];
  parts.push(impact.tasks ? `${capitalize(plural(impact.tasks, ['zadanie przejdzie', 'zadania przejdą', 'zadań przejdzie']))} razem z ${list.kind === 'project' ? 'nim' : 'nią'} (z tagami, komentarzami, załącznikami i przypomnieniami).` : `${list.kind === 'project' ? 'Projekt jest pusty' : 'Lista jest pusta'}.`);
  if (impact.dependencies) parts.push(`Zależności z zadaniami spoza ${list.kind === 'project' ? 'projektu' : 'listy'} (${impact.dependencies}) zostaną usunięte — „Cofnij” ich nie przywróci.`);
  if (impact.shared) parts.push(`Osoby z „${source}”, które nie należą do „${target}”, przestaną ${list.kind === 'project' ? 'go' : 'ją'} widzieć.`);
  return parts.join(' ');
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
