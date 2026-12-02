/**
 * Sekcja „Dokumenty” ekranu zadania (M23, D4 — jak `TaskDocumentsField` na webie): powiązania zadania z dokumentami
 * przestrzeni — „wymaga” (z wymaganym statusem; brak = pytanie przy „Ukończ”), „tworzy”, „dotyczy”. „+ Powiąż”
 * wybiera rolę i dokument z wyszukiwarką, „+ Nowy” zakłada dokument w folderze projektu (przy „wymaga” —
 * „Wymagany”). Dotknięcie dokumentu otwiera go; „pominięto” wraca jednym dotknięciem. Reguły w core
 * `task-documents.ts`.
 */
import {
  compareText,
  createDocumentOps,
  documentGate,
  linkDocumentOps,
  linkRoleProblem,
  projectFolderId,
  projectRootNode,
  REQUIRED_DOCUMENT_STATUS,
  requiredStatusOps,
  sortTaskLinks,
  TASK_DOCUMENT_ROLE,
  unlinkDocumentOps,
  type DocItem,
  type RequiredDocumentStatus,
  type TaskDocLink,
  type TaskDocumentRole,
  type ViewTask,
} from '@taskplanner/core';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { useAppData } from '@/lib/app-data';
import { useDocsData, useTaskDocuments } from '@/lib/documents';

import { useTaskActions } from './actions';
import { DOC_ICON, openDocument, StatusText } from './documents';
import { PanelSection } from './panel-section';
import { pickOption } from './pickers';
import { Button, Chip, Row, usePalette } from './ui';

const ROLES = Object.keys(TASK_DOCUMENT_ROLE) as TaskDocumentRole[];
const REQUIRED = Object.keys(REQUIRED_DOCUMENT_STATUS) as RequiredDocumentStatus[];

export function TaskDocumentsField({ task, readOnly = false }: { task: ViewTask; readOnly?: boolean }) {
  const p = usePalette();
  const data = useAppData();
  const { run, notify } = useTaskActions();
  const linked = useTaskDocuments(task.id);
  const docs = useDocsData(task.workspaceId);
  const [creating, setCreating] = useState(false);
  const [role, setRole] = useState<TaskDocumentRole>(() => (linkRoleProblem(task, 'requires') ? 'reference' : 'requires'));
  const [name, setName] = useState('');

  const links = useMemo(() => linked.map((l) => l.link), [linked]);
  const byId = useMemo(() => new Map(linked.flatMap((l) => (l.doc ? [[l.doc.id, l.doc] as const] : []))), [linked]);
  const missing = useMemo(() => new Set(documentGate(task.id, links, byId).map((i) => i.link.id)), [task.id, links, byId]);
  const items = sortTaskLinks(linked.map((l) => ({ ...l, title: l.doc?.title ?? '' })));
  const project = data.lists.find((l) => l.id === task.listId && l.kind !== 'inbox');
  const roles = ROLES.filter((r) => !linkRoleProblem(task, r));

  const link = async () => {
    const chosenRole = roles.length > 1 ? await pickOption<TaskDocumentRole>('Zadanie…', roles.map((r) => ({ label: `${TASK_DOCUMENT_ROLE[r].label} — ${TASK_DOCUMENT_ROLE[r].hint}`, value: r }))) : roles[0];
    if (!chosenRole) return;
    const taken = new Set(links.filter((l) => l.role === chosenRole).map((l) => l.documentId));
    const candidates = docs.documents
      .filter((d) => !d.deletedAt && !taken.has(d.id))
      .sort((a, b) => Number(b.listId === task.listId) - Number(a.listId === task.listId) || compareText(a.title, b.title));
    if (!candidates.length) return notify('W tej przestrzeni nie ma dokumentów do powiązania — dodaj nowy.');
    const doc = await pickOption<DocItem>(
      `${TASK_DOCUMENT_ROLE[chosenRole].label} — dokument`,
      candidates.map((d) => ({ label: `${DOC_ICON[d.kind]} ${d.title}${d.number ? ` · ${d.number}` : ''}`, value: d })),
      { search: true },
    );
    if (!doc) return;
    try {
      const made = linkDocumentOps({ task, documentId: doc.id, role: chosenRole, existing: links });
      if (!made.ops.length) return notify(`„${doc.title}” jest już powiązany w tej roli.`);
      void run(made.ops, { text: `Powiązano „${doc.title}” (${TASK_DOCUMENT_ROLE[chosenRole].label.toLowerCase()})`, undo: made.undo });
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    }
  };

  const create = () => {
    const title = name.trim();
    if (!title || !project) return;
    try {
      const root = docs.folders.find((f) => f.id === projectFolderId(project.id)) ?? null;
      // „Wymaga” = brakujący dokument („Wymagany”); „tworzy” / „dotyczy” = szkic.
      const doc = createDocumentOps({ folder: projectRootNode(project, root), kind: 'file', title, status: role === 'requires' ? 'required' : 'draft' });
      const made = linkDocumentOps({ task, documentId: doc.id, role, existing: links });
      void run([...doc.ops, ...made.ops], { text: `Nowy dokument „${title}” w „${project.name}”`, undo: [...made.undo, ...doc.undo] });
      setName('');
      setCreating(false);
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    }
  };

  const unlink = (l: TaskDocLink, title: string) => {
    const ops = unlinkDocumentOps(l);
    void run(ops.ops, { text: `Usunięto powiązanie z „${title || 'dokumentem'}”`, undo: ops.undo });
  };
  const setRequired = async (l: TaskDocLink) => {
    const status = await pickOption<RequiredDocumentStatus>(
      'Wymagany status dokumentu',
      REQUIRED.map((s) => ({ label: REQUIRED_DOCUMENT_STATUS[s], value: s, selected: s === (l.requiredStatus ?? 'ready') })),
    );
    if (!status) return;
    const ops = requiredStatusOps(l, status);
    if (ops.ops.length) void run(ops.ops, { text: `Wymagany: ${REQUIRED_DOCUMENT_STATUS[status]}`, undo: ops.undo });
  };
  const unwaive = (l: TaskDocLink) =>
    void run([{ table: 'task_documents', id: l.id, patch: { waived_at: null } }], {
      text: 'Brak dokumentu znowu wstrzymuje ukończenie',
      undo: [{ table: 'task_documents', id: l.id, patch: { waived_at: l.waivedAt } }],
    });

  const count = links.length ? (missing.size ? `${links.length} · brak ${missing.size}` : String(links.length)) : undefined;
  return (
    <PanelSection
      id="documents"
      title="Dokumenty"
      count={count}
      readable
      right={
        readOnly ? undefined : (
          <View style={{ flexDirection: 'row', gap: 6 }}>
            <Chip label="+ Powiąż" onPress={() => void link()} />
            {project ? <Chip label="+ Nowy" selected={creating} onPress={() => setCreating((c) => !c)} /> : null}
          </View>
        )
      }
    >
      {creating && project && !readOnly ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: p.muted, fontSize: 12 }}>{`Nowy dokument w folderze projektu „${project.name}”`}</Text>
          <View style={styles.chips}>
            {roles.map((r) => (
              <Chip key={r} label={TASK_DOCUMENT_ROLE[r].label} selected={role === r} onPress={() => setRole(r)} />
            ))}
          </View>
          <TextInput
            autoFocus
            value={name}
            onChangeText={setName}
            placeholder="Nazwa dokumentu, np. Protokół odbioru"
            placeholderTextColor={p.muted}
            onSubmitEditing={create}
            style={[styles.input, { color: p.fg, borderColor: p.border }]}
          />
          <Row>
            <Button title="Dodaj" disabled={!name.trim()} onPress={create} />
            <Button title="Anuluj" kind="secondary" onPress={() => setCreating(false)} />
          </Row>
        </View>
      ) : null}
      {items.map(({ link: l, doc }) => (
        <View key={l.id} style={[styles.row, { borderColor: p.border }]}>
          <Text style={{ color: p.muted, fontSize: 12, width: 56 }}>{TASK_DOCUMENT_ROLE[l.role].label}</Text>
          <Pressable accessibilityRole="button" disabled={!doc} onPress={() => doc && openDocument(doc.id)} style={({ pressed }) => ({ flex: 1, gap: 2, opacity: pressed ? 0.6 : 1 })}>
            <Text style={{ color: doc ? p.fg : p.muted, fontSize: 14 }} numberOfLines={2}>
              {missing.has(l.id) ? '⚠ ' : ''}
              {doc ? `${DOC_ICON[doc.kind]} ${doc.title}` : 'Dokument niedostępny'}
            </Text>
            <View style={styles.chips}>
              {doc ? <StatusText status={doc.status} /> : null}
              {l.role === 'requires' ? (
                <Text style={{ color: readOnly ? p.muted : p.accent, fontSize: 12 }} onPress={readOnly ? undefined : () => void setRequired(l)}>
                  {`wymaga: ${REQUIRED_DOCUMENT_STATUS[l.requiredStatus ?? 'ready']}`}
                </Text>
              ) : null}
              {l.waivedAt ? (
                <Text style={{ color: p.muted, fontSize: 12 }} onPress={readOnly ? undefined : () => unwaive(l)}>
                  {readOnly ? 'ukończono bez niego' : 'ukończono bez niego · cofnij'}
                </Text>
              ) : null}
            </View>
          </Pressable>
          {readOnly ? null : (
            <Text accessibilityRole="button" accessibilityLabel="Usuń powiązanie" style={{ color: p.muted, fontSize: 16, paddingHorizontal: 6 }} onPress={() => unlink(l, doc?.title ?? '')}>
              ✕
            </Text>
          )}
        </View>
      ))}
      {!items.length && !creating ? <Text style={{ color: p.muted, fontSize: 13 }}>Brak powiązanych dokumentów.</Text> : null}
    </PanelSection>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 15 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
});
