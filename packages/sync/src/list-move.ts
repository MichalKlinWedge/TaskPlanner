/**
 * Przeniesienie listy do innej przestrzeni (v1.x): skutki do pytania przed zmianą
 * (`moveListQuestion` w `@taskplanner/core`). Wspólne dla webu (`TabStore.query`) i telefonu
 * (`engine.db.all`); samo przeniesienie to zwykłe `mutateMany` z `moveListOps`.
 */
import type { ListMoveImpact } from '@taskplanner/core';

import type { BackupQuery } from './backup.ts';

/** Zadania listy, zależności z zadaniami spoza niej (serwer je usunie) i czy przestrzeń ma innych członków. */
export async function readListMoveImpact(query: BackupQuery, listId: string): Promise<ListMoveImpact> {
  const [row] = await query<{ tasks: number; dependencies: number; members: number | null }>(
    `select (select count(*) from tasks where list_id = ? and deleted_at is null) as tasks,
            (select count(*) from task_dependencies d
               join tasks p on p.id = d.predecessor_id and p.deleted_at is null
               join tasks s on s.id = d.successor_id and s.deleted_at is null
              where d.deleted_at is null and (p.list_id = ?) <> (s.list_id = ?)) as dependencies,
            (select x.members from lists l join _scopes x on x.id = l.scope_id where l.id = ?) as members`,
    [listId, listId, listId, listId],
  );
  return { tasks: Number(row?.tasks ?? 0), dependencies: Number(row?.dependencies ?? 0), shared: Number(row?.members ?? 1) > 1 };
}
