import { describe, expect, it } from 'vitest';

import { canMoveList, listKindPatch, listMoveTargets, moveListOps, moveListQuestion, type MovableList } from '../lists.ts';

describe('listKindPatch', () => {
  it('projekt → lista czyści status i daty; lista → projekt jest aktywny', () => {
    expect(listKindPatch({ kind: 'project', projectStatus: 'on_hold' }, 'list')).toEqual({ kind: 'list', project_status: null, start_date: null, end_date: null });
    expect(listKindPatch({ kind: 'list', projectStatus: null }, 'project')).toEqual({ kind: 'project', project_status: 'active' });
  });

  it('bez zmiany — nic; Inbox ma stały rodzaj', () => {
    expect(listKindPatch({ kind: 'project', projectStatus: 'done' }, 'project')).toEqual({});
    expect(() => listKindPatch({ kind: 'inbox', projectStatus: null }, 'list')).toThrow('Inbox');
  });
});

const list: MovableList = { id: 'L', name: 'Remont', kind: 'project', workspaceId: 'W1', sortKey: 'b', guestAccess: null };
const spaces = [
  { id: 'W1', name: 'Dom', role: 'owner' as const },
  { id: 'W2', name: 'Praca', role: null },
  { id: 'W3', name: 'Cudza', role: 'editor' as const },
  { id: 'W4', name: 'Podgląd', role: 'viewer' as const },
  { id: 'W5', name: 'Stara', role: 'owner' as const, archivedAt: '2026-11-01T00:00:00Z' },
];

describe('przeniesienie listy do innej przestrzeni', () => {
  it('tylko właściciel przestrzeni źródłowej i nigdy Inbox', () => {
    expect(canMoveList(list, 'owner')).toBe(true);
    expect(canMoveList(list, null)).toBe(true);
    expect(canMoveList(list, 'editor')).toBe(false);
    expect(canMoveList({ kind: 'inbox' }, 'owner')).toBe(false);
  });

  it('cele: inne, niezarchiwizowane, z zapisem; jako edytor tylko lista z edycją dla gości', () => {
    expect(listMoveTargets(list, spaces).map((w) => w.id)).toEqual(['W2', 'W3']);
    expect(listMoveTargets({ ...list, guestAccess: 'view' }, spaces).map((w) => w.id)).toEqual(['W2']);
  });

  it('zakres i klucz na końcu list celu, cofnięcie wraca do starych', () => {
    const { ops, undo } = moveListOps(list, 'W2', ['c', 'a5', 'd']);
    expect(ops).toHaveLength(1);
    expect(ops[0]!.patch.scope_id).toBe('W2');
    expect(String(ops[0]!.patch.sort_key) > 'd').toBe(true);
    expect(undo).toEqual([{ table: 'lists', id: 'L', patch: { scope_id: 'W1', sort_key: 'b' } }]);
    expect(String(moveListOps(list, 'W2', []).ops[0]!.patch.sort_key) > 'a').toBe(true);
    expect(moveListOps(list, 'W1', []).ops).toEqual([]);
    expect(() => moveListOps({ ...list, kind: 'inbox' }, 'W2', [])).toThrow('Inbox');
  });

  it('pytanie: liczba zadań, usuwane zależności, utrata wglądu', () => {
    expect(moveListQuestion(list, 'Dom', 'Praca', { tasks: 5, dependencies: 2, shared: true })).toBe(
      'Przenieść projekt „Remont” z przestrzeni „Dom” do „Praca”? 5 zadań przejdzie razem z nim (z tagami, komentarzami, załącznikami i przypomnieniami). ' +
        'Zależności z zadaniami spoza projektu (2) zostaną usunięte — „Cofnij” ich nie przywróci. Osoby z „Dom”, które nie należą do „Praca”, przestaną go widzieć.',
    );
    expect(moveListQuestion({ name: 'Zakupy', kind: 'list' }, 'Dom', 'Praca', { tasks: 0, dependencies: 0, shared: false })).toBe(
      'Przenieść listę „Zakupy” z przestrzeni „Dom” do „Praca”? Lista jest pusta.',
    );
    expect(moveListQuestion({ name: 'Zakupy', kind: 'list' }, 'Dom', 'Praca', { tasks: 1, dependencies: 0, shared: false })).toContain('1 zadanie przejdzie razem z nią');
  });
});
