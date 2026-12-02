/**
 * Zmiany grupowe dokumentów na telefonie (jak `document-bulk.tsx` na webie): przytrzymanie wiersza na ekranie
 * Dokumentów włącza zaznaczanie, pasek nad listą zmienia status, wiąże z zadaniem (rola, przy „wymaga” — wymagany
 * status), ustawia termin i ważność, przenosi do folderu i wyrzuca do kosza. Jeden zapis = jedno „Cofnij” (core
 * `document-bulk.ts`); dokumenty tylko do podglądu są pomijane (licznik w komunikacie). Działa offline.
 */
import {
  bulkDateOps,
  bulkDocumentsNote,
  bulkLinkDocumentsOps,
  bulkLinkHead,
  bulkStatusHead,
  bulkStatusOps,
  compareText,
  deleteDocumentsOps,
  DOCUMENT_STATUS,
  flattenFolders,
  isOpen,
  linkRoleProblem,
  plural,
  REQUIRED_DOCUMENT_STATUS,
  shortDate,
  TASK_DOCUMENT_ROLE,
  taskDocumentFromRow,
  type DocItem,
  type DocumentStatus,
  type FolderNode,
  type RequiredDocumentStatus,
  type TaskDocumentRole,
  type TaskOp,
  type ViewTask,
} from '@taskplanner/core';
import type { SqlRow } from '@taskplanner/sync';
import { StyleSheet, Text, View } from 'react-native';

import { listEditable, useView } from '@/lib/app-data';
import { useLocalQuery } from '@/lib/local-query';

import { confirm, useTaskActions } from './actions';
import { pickDate, pickOption } from './pickers';
import { Chip, usePalette } from './ui';

const STATUSES = Object.keys(DOCUMENT_STATUS) as DocumentStatus[];
const ROLES = Object.keys(TASK_DOCUMENT_ROLE) as TaskDocumentRole[];
const REQUIRED = Object.keys(REQUIRED_DOCUMENT_STATUS) as RequiredDocumentStatus[];
const DOCS = ['dokument', 'dokumenty', 'dokumentów'] as const;

export function DocumentBulkBar({
  selected,
  total,
  workspaceId,
  tree,
  canEdit,
  moveDocs,
  onSelectAll,
  onClear,
}: {
  selected: readonly DocItem[];
  /** Ile dokumentów jest na liście („Wszystkie” znika, gdy zaznaczono wszystkie). */
  total: number;
  workspaceId: string;
  tree: readonly FolderNode[];
  canEdit: (listId: string | null) => boolean;
  moveDocs: (docs: readonly DocItem[], target: FolderNode) => Promise<void>;
  onSelectAll: () => void;
  onClear: () => void;
}) {
  const p = usePalette();
  const { data, today } = useView();
  const { run, notify } = useTaskActions();
  const editable = selected.filter((d) => canEdit(d.listId));
  const readOnly = selected.length - editable.length;
  const links = useLocalQuery(
    ['task_documents'],
    async (engine) => (await engine.db.all<SqlRow>('select * from task_documents where deleted_at is null')).map(taskDocumentFromRow),
    [],
  );

  const apply = async (made: { ops: TaskOp[]; undo: TaskOp[] }, text: string) => {
    if (!made.ops.length) return notify(text);
    await run(made.ops, { text, undo: made.undo });
  };

  const setStatus = async () => {
    const status = await pickOption<DocumentStatus>(
      `Status — ${plural(editable.length, DOCS)}`,
      STATUSES.map((s) => ({ label: DOCUMENT_STATUS[s], value: s })),
    );
    if (!status) return;
    const made = bulkStatusOps(editable, status);
    await apply(made, bulkDocumentsNote(bulkStatusHead(status), { changed: made.changed, unchanged: made.unchanged, readOnly }));
  };

  const setDate = async (field: 'due_date' | 'valid_until') => {
    const label = field === 'due_date' ? 'Termin' : 'Ważny do';
    const date = await pickDate({ title: `${label} — ${plural(editable.length, DOCS)}`, value: null, today, allowNone: true });
    if (date === undefined) return;
    const made = bulkDateOps(editable, field, date);
    await apply(made, bulkDocumentsNote(date ? `${label} ${shortDate(date)}` : `${label} — usunięto`, { changed: made.changed, unchanged: made.unchanged, readOnly }));
  };

  const link = async () => {
    const role = await pickOption<TaskDocumentRole>(
      'Zadanie…',
      ROLES.map((r) => ({ label: `${TASK_DOCUMENT_ROLE[r].label} — ${TASK_DOCUMENT_ROLE[r].hint}`, value: r })),
    );
    if (!role) return;
    let required: RequiredDocumentStatus = 'ready';
    if (role === 'requires') {
      const chosen = await pickOption<RequiredDocumentStatus>(
        'Wymagany status dokumentów',
        REQUIRED.map((s) => ({ label: REQUIRED_DOCUMENT_STATUS[s], value: s, selected: s === 'ready' })),
      );
      if (!chosen) return;
      required = chosen;
    }
    const lists = new Set(editable.map((d) => d.listId).filter(Boolean));
    const candidates = data.tasks
      .filter((t) => t.workspaceId === workspaceId && t.status !== 'cancelled' && listEditable(data, t.listId) && !linkRoleProblem(t, role))
      .sort((a, b) => Number(lists.has(b.listId)) - Number(lists.has(a.listId)) || Number(!isOpen(a)) - Number(!isOpen(b)) || compareText(a.title, b.title));
    if (!candidates.length) return notify('W tej przestrzeni nie ma zadań, które można powiązać w tej roli.');
    const task = await pickOption<ViewTask>(
      `${TASK_DOCUMENT_ROLE[role].label} — zadanie`,
      candidates.map((t) => ({
        label: `${isOpen(t) ? '' : '✓ '}${t.title}`,
        hint: [data.lists.find((l) => l.id === t.listId)?.name, t.dueDate ? shortDate(t.dueDate) : null].filter(Boolean).join(' · '),
        value: t,
      })),
      { search: true },
    );
    if (!task) return;
    try {
      const made = bulkLinkDocumentsOps({ task, docs: editable, role, requiredStatus: required, existing: (links ?? []).filter((l) => l.taskId === task.id) });
      await apply(made, bulkDocumentsNote(bulkLinkHead(task.title, role, required), { changed: made.linked, already: made.already, otherWorkspace: made.otherWorkspace, readOnly }));
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    }
  };

  const move = async () => {
    const target = await pickOption<FolderNode>(
      `Przenieś ${plural(editable.length, DOCS)} do`,
      flattenFolders(tree as FolderNode[])
        .filter((f) => canEdit(f.listId))
        .map((f) => ({ label: `${'  '.repeat(f.depth - 1)}${f.root ? '🗂' : '📁'} ${f.name}`, value: f })),
      { search: true },
    );
    if (target) await moveDocs(editable, target);
  };

  const remove = async () => {
    if (!(await confirm(`Przenieść do kosza ${plural(editable.length, DOCS)}?`, readOnly ? `${readOnly} tylko do podglądu zostanie.` : 'Przywrócisz je przyciskiem „Cofnij”.', 'Do kosza', 'Anuluj'))) return;
    const made = deleteDocumentsOps(editable);
    await run(made.ops, { text: `${plural(editable.length, DOCS)} w koszu`, undo: made.undo });
    onClear();
  };

  return (
    <View style={[styles.bar, { borderColor: p.accent, backgroundColor: p.selected }]} accessibilityLabel="Zmiany grupowe dokumentów">
      <Text style={{ color: p.fg, fontSize: 14, fontWeight: '600' }}>
        Zaznaczono {plural(selected.length, DOCS)}
        {readOnly ? <Text style={{ color: p.muted, fontWeight: '400' }}> ({readOnly} tylko do podglądu)</Text> : null}
      </Text>
      <View style={styles.chips}>
        {editable.length ? (
          <>
            <Chip label="Status…" onPress={() => void setStatus()} />
            <Chip label="☑ Powiąż z zadaniem" onPress={() => void link()} />
            <Chip label="📅 Termin" onPress={() => void setDate('due_date')} />
            <Chip label="⏳ Ważny do" onPress={() => void setDate('valid_until')} />
            <Chip label="⇄ Przenieś" onPress={() => void move()} />
            <Chip label="🗑 Do kosza" onPress={() => void remove()} />
          </>
        ) : null}
        {selected.length < total ? <Chip label="Zaznacz wszystkie" onPress={onSelectAll} /> : null}
        <Chip label="✕ Zakończ" onPress={onClear} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { gap: 8, padding: 10, borderWidth: 1, borderRadius: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
