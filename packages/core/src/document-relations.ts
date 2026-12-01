/**
 * Relacje między dokumentami (SPECYFIKACJA M23, etap D3): `documents.relations` to jedno pole LWW
 * (lista `{ kind, id }`, ≤ 50). Ręcznie dodaje się „zastępuje” (stary dokument dostaje „Nieaktualny” w tym
 * samym zapisie) i „wynika z”; „odpowiedź na” i „załącznik do” przychodzą z importu maila. Pętle tej samej
 * relacji są odrzucane. Relacje działają w obrębie jednej przestrzeni.
 */
import type { DocItem, DocOps } from './documents.ts';
import type { DocumentRelations } from './schemas/model.ts';
import type { DocumentRelationKind } from './schemas/primitives.ts';
import type { TaskOp } from './tasks.ts';

export const DOCUMENT_RELATIONS_MAX = 50;
/** Relacje, które użytkownik dodaje / usuwa ręcznie. */
export const EDITABLE_RELATIONS: readonly DocumentRelationKind[] = ['supersedes', 'derived_from'];

export interface RelationRow {
  kind: DocumentRelationKind;
  /** `out` = ten dokument wskazuje `doc`, `in` = `doc` wskazuje ten dokument. */
  direction: 'out' | 'in';
  id: string;
  /** `null` — wskazanego dokumentu nie ma (jeszcze nie zaimportowany mail albo usunięty na stałe). */
  doc: DocItem | null;
}

/** Relacje dokumentu w obie strony (bez usuniętych dokumentów po drugiej stronie). */
export function documentRelations(doc: DocItem, docs: readonly DocItem[]): RelationRow[] {
  const byId = new Map(docs.map((d) => [d.id, d]));
  const out: RelationRow[] = doc.relations.map((r) => {
    const target = byId.get(r.id) ?? null;
    return { kind: r.kind, direction: 'out', id: r.id, doc: target && !target.deletedAt ? target : null };
  });
  const incoming: RelationRow[] = docs
    .filter((d) => d.id !== doc.id && !d.deletedAt)
    .flatMap((d) => d.relations.filter((r) => r.id === doc.id).map((r): RelationRow => ({ kind: r.kind, direction: 'in', id: d.id, doc: d })));
  return [...out, ...incoming];
}

/** Czy z `from` po relacjach `kind` da się dojść do `to`. */
function reaches(docs: readonly DocItem[], kind: DocumentRelationKind, from: string, to: string): boolean {
  const byId = new Map(docs.map((d) => [d.id, d]));
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const r of byId.get(id)?.relations ?? []) if (r.kind === kind) stack.push(r.id);
  }
  return false;
}

/** Dlaczego nie da się dodać relacji `doc` —`kind`→ `target`; `null` = można. */
export function relationProblem(doc: DocItem, kind: DocumentRelationKind, target: DocItem, docs: readonly DocItem[]): string | null {
  if (target.id === doc.id) return 'Dokument nie może wskazywać sam siebie.';
  if (target.deletedAt) return 'Ten dokument jest w koszu.';
  if (target.workspaceId !== doc.workspaceId) return 'Relacje łączą dokumenty jednej przestrzeni.';
  if (doc.relations.some((r) => r.kind === kind && r.id === target.id)) return 'Ta relacja już jest.';
  if (doc.relations.length >= DOCUMENT_RELATIONS_MAX) return `Najwyżej ${DOCUMENT_RELATIONS_MAX} relacji w dokumencie.`;
  if (reaches(docs, kind, target.id, doc.id)) return 'To utworzyłoby pętlę.';
  if (kind === 'supersedes' && docs.some((d) => d.id !== doc.id && !d.deletedAt && d.relations.some((r) => r.kind === 'supersedes' && r.id === target.id)))
    return 'Ten dokument jest już zastąpiony innym.';
  return null;
}

/** Dodaje relację; „zastępuje” ustawia wskazanemu dokumentowi status „Nieaktualny” (cofnięcie przywraca). */
export function addRelationOps(doc: DocItem, kind: DocumentRelationKind, target: DocItem, docs: readonly DocItem[]): DocOps {
  const problem = relationProblem(doc, kind, target, docs);
  if (problem) throw new Error(problem);
  const relations: DocumentRelations = [...doc.relations, { kind, id: target.id }];
  const ops: TaskOp[] = [{ table: 'documents', id: doc.id, patch: { relations } }];
  const undo: TaskOp[] = [{ table: 'documents', id: doc.id, patch: { relations: doc.relations } }];
  if (kind === 'supersedes' && target.status !== 'obsolete') {
    ops.push({ table: 'documents', id: target.id, patch: { status: 'obsolete' } });
    undo.push({ table: 'documents', id: target.id, patch: { status: target.status } });
  }
  return { ops, undo };
}

/** Usuwa relację z dokumentu `owner` (ten, który wskazuje). Status zastąpionego dokumentu zostaje. */
export function removeRelationOps(owner: DocItem, kind: DocumentRelationKind, targetId: string): DocOps {
  const relations = owner.relations.filter((r) => !(r.kind === kind && r.id === targetId));
  if (relations.length === owner.relations.length) return { ops: [], undo: [] };
  return {
    ops: [{ table: 'documents', id: owner.id, patch: { relations } }],
    undo: [{ table: 'documents', id: owner.id, patch: { relations: owner.relations } }],
  };
}

/** Kandydaci do relacji `kind` z `doc` (dla wyszukiwarki): ta sama przestrzeń, bez koszyka i bez odrzuconych. */
export function relationCandidates(doc: DocItem, kind: DocumentRelationKind, docs: readonly DocItem[]): DocItem[] {
  return docs.filter((d) => d.workspaceId === doc.workspaceId && relationProblem(doc, kind, d, docs) === null);
}
