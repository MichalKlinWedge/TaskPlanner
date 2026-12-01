/**
 * „Powiel” (v1.x): odczyt zadania z poddrzewem z lokalnej bazy do `duplicateTaskOps`
 * w `@taskplanner/core`. Wspólne dla webu (`TabStore.query`) i telefonu (`engine.db.all`).
 */
import type { TaskCopySource } from '@taskplanner/core';

import type { BackupQuery } from './backup.ts';
import { decodeRow } from './merge.ts';

/** Zadanie `taskId` i nieusunięte podzadania: tagi, uczestnicy, przypomnienia użytkownika, linki. */
export async function readTaskCopySource(query: BackupQuery, taskId: string, userId: string): Promise<TaskCopySource> {
  const subtree = `with recursive tree(id) as (
      select id from tasks where id = ? and deleted_at is null
      union select t.id from tasks t join tree on t.parent_id = tree.id where t.deleted_at is null
    )`;
  const rows = await query(`${subtree} select tasks.* from tasks join tree on tree.id = tasks.id`, [taskId]);
  const tasks = rows.map((row) => decodeRow<TaskCopySource['tasks'][number]>('tasks', row));
  const root = tasks.find((t) => t.id === taskId);
  if (!root) throw new Error('Nie ma takiego zadania.');
  const [next] = await query<{ sort_key: string | null }>(
    'select min(sort_key) as sort_key from tasks where deleted_at is null and list_id = ? and parent_id is ? and sort_key > ?',
    [root.list_id, root.parent_id, root.sort_key],
  );
  const tags = await query<TaskCopySource['tags'][number]>(
    `${subtree} select tt.task_id, tt.tag_id, tt.sort_key from task_tags tt join tree on tree.id = tt.task_id
      where tt.deleted_at is null order by tt.task_id, tt.sort_key is null, tt.sort_key, tt.rowid`,
    [taskId],
  );
  const participants = await query<TaskCopySource['participants'][number]>(
    `${subtree} select p.task_id, p.collaborator_id from task_participants p join tree on tree.id = p.task_id where p.deleted_at is null order by p.rowid`,
    [taskId],
  );
  const reminders = await query<TaskCopySource['reminders'][number]>(
    `${subtree} select r.task_id, r.kind, r.offset_min from reminders r join tree on tree.id = r.task_id
      where r.deleted_at is null and (r.created_by is null or r.created_by = ?) order by r.rowid`,
    [taskId, userId],
  );
  const links = await query(
    `${subtree} select a.* from attachments a join tree on tree.id = a.task_id where a.deleted_at is null and a.kind = 'link' and a.url is not null order by a.rowid`,
    [taskId],
  );
  return {
    tasks,
    nextSortKey: next?.sort_key ?? null,
    tags,
    participants,
    reminders: reminders.map((r) => ({ ...r, offset_min: r.offset_min === null ? null : Number(r.offset_min) })),
    links: links.map((row) => decodeRow<TaskCopySource['links'][number]>('attachments', row)),
  };
}
