/**
 * Synchronizacja local-first (SPECYFIKACJA §6). Adaptery lokalnej bazy są w osobnych wejściach:
 * `@taskplanner/sync/node` (testy, narzędzia), `@taskplanner/sync/expo`, `@taskplanner/sync/wasm`.
 */
export { applyBackupPlan, exportBackup, planBackupImport, type BackupMutate, type BackupQuery } from './backup.ts';
export { addChange, mergeChanges, wholeTables, type ChangeSet, type TableChanges } from './changes.ts';
export { READONLY_SCOPE_MESSAGE, ReadOnlyScopeError, SyncEngine, type PullProgress, type SyncEngineOptions } from './engine.ts';
export { createLocalDb, type LocalDb, type SqlDriver, type SqlRow, type SqlValue } from './local-db.ts';
export { decodeRow, encodeRow, mergeClocks, mergeRemote, parseClock, type FieldClock, type RemoteRow } from './merge.ts';
export { supabaseRemote, type PullResult, type PushOp, type PushResult, type RejectedOp, type Remote, type ScopeInfo } from './remote.ts';
export {
  isSyncedTable,
  localColumns,
  localSchema,
  READONLY,
  READONLY_TABLES,
  SYNCED_TABLES,
  TABLES,
  writableFields,
  type ReadonlyTable,
  type SyncedTable,
  type TableSpec,
} from './specs.ts';
export { purgeDocuments, purgeTasks, type PurgeOptions } from './purge.ts';
export { readListMoveImpact } from './list-move.ts';
export { readProjectSource } from './templates.ts';
export { DOC_GATE_SQL, DOC_LINKS_SQL, docGateCountsFrom, docGateData, docInfoFrom, readDocGate } from './doc-gate.ts';
export { readTaskCopySource } from './task-copy.ts';
export { readTakeOverUsage } from './take-over.ts';
export { createTaskCache, TASK_COLUMNS, TRASH_SQL, type TaskCache, type TaskEntry } from './task-cache.ts';
export { connectTabs, STALE_LEADER_MESSAGE, TAB_PROTOCOL, type TabStore, type TabStoreOptions } from './tabs.ts';
export { createFileQueue, FileUploadError, memoryFileStore, retryDelayMs, supabaseUploader, type FileData, type FileQueue, type FileQueueOptions, type FileStore, type PendingFile } from './files.ts';
export { exportWorkspace, workspaceImportContext, type WorkspaceExportInput, type WorkspaceImportContext } from './workspace-file.ts';
