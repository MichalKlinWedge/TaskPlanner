/**
 * Ekran listy zadań: sekcje (Zaległe / Dziś / dni / grupy) na `SectionList` (wirtualizacja przy
 * tysiącach zadań), cel przycisku „+” szybkiego dodawania w nagłówku (`useQuickAddTarget`) i pasek operacji na zaznaczonych (przy jednym
 * zaznaczonym zadaniu także „+ Podzadanie” — jak „+” przy wierszu na webie; na liście z ręczną kolejnością
 * „↑ ↓ ⇥ ⇤” przesuwają całe zaznaczenie — jak przeciąganie zaznaczonych na webie).
 * Otwarcie: najpierw ekran z pierwszymi wierszami bez gestów (`initialNumToRender`, `RowsInteractive`),
 * reszta wierszy i gesty przesunięcia w pierwszej wolnej chwili po narysowaniu.
 * Kolumny („Kolumny” widoku), które nie mieszczą się obok tytułu, przewijają wiersze w poziomie
 * (`WideList`); nagłówek ekranu i sekcje stoją wtedy w miejscu (`Sticky`).
 */
import { canAddSubtask, draggedRoots, keepShownSelection, nudgeTaskOps, nudgeTasksOps, plural, treeMoveUndo, type TaskNudge } from '@taskplanner/core';
import { router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { BackHandler, Pressable, SectionList, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { useAnimatedScrollHandler, useSharedValue } from 'react-native-reanimated';

import { useAppData } from '@/lib/app-data';

import { useTaskActions } from './actions';
import { pickOption } from './pickers';
import { bulkAssignee, bulkDate, bulkTag, pickList, pickPriority } from './task-menus';
import { columnsRowWidth, RowsInteractive, RowsSelectable, Sticky, TaskRow, WideList, type TaskRowProps } from './task-row';
import { usePalette } from './ui';

export interface RowItem extends TaskRowProps {
  key: string;
}

export interface TaskSection {
  key: string;
  title?: string;
  count?: number;
  tone?: 'bad';
  data: RowItem[];
  /** Pod sekcją (np. „+ Dodaj” na dzień). */
  footer?: ReactNode;
  /** Stopka to wyposażenie widoku (np. „Plan dnia”), nie treść — przy braku zadań pod nią i tak stoi komunikat `empty`. */
  chrome?: boolean;
}

export function TaskSections({ sections, header, empty, quickAdd, reorder }: { sections: TaskSection[]; header?: ReactElement; empty?: string; quickAdd?: QuickAddParams | null; reorder?: readonly string[] }) {
  const p = usePalette();
  const visible = useMemo(() => sections.filter((s) => s.data.length || s.footer), [sections]);
  const blank = !visible.some((s) => s.data.length || (s.footer && !s.chrome));
  // Gesty przesunięcia wierszy dopiero po pierwszym narysowaniu (nikt nie przesuwa wiersza w trakcie otwierania ekranu).
  const [interactive, setInteractive] = useState(false);
  useEffect(() => {
    // Pierwsza wolna chwila wątku JS po narysowaniu (najpóźniej po 500 ms).
    const idle = requestIdleCallback(() => setInteractive(true), { timeout: 500 });
    return () => cancelIdleCallback(idle);
  }, []);
  // Zaznaczenie dotyczy tego ekranu — po wyjściu z niego znika. Po akcji grupowej zostaje (R-12, jak na
  // webie), ale zadania, które zniknęły z widoku (przeniesione, ukończone tam, gdzie ukończonych nie widać), wypadają.
  const { selected, setSelected } = useTaskActions();
  useFocusEffect(useCallback(() => () => setSelected([]), [setSelected]));
  // „+” w nagłówku dodaje tam, gdzie ten ekran (lista, „Dziś” z dzisiejszym terminem, tag…); `null` — bez „+”.
  const target = quickAdd === null ? 'null' : JSON.stringify(quickAdd ?? {});
  useFocusEffect(useCallback(() => focusQuickAddTarget(JSON.parse(target) as QuickAddParams | null), [target]));
  const shown = useMemo(() => new Set(sections.flatMap((s) => s.data.map((row) => row.task.id))), [sections]);
  const shownBefore = useRef(shown);
  useEffect(() => {
    const before = shownBefore.current;
    shownBefore.current = shown;
    if (!selected.size) return;
    const ids = [...selected];
    const kept = keepShownSelection(ids, before, shown);
    if (kept !== ids) setSelected(kept);
  }, [shown, selected, setSelected]);

  // Szeroka lista: wiersze z kolumnami szersze niż ekran → poziome przewijanie całej listy.
  const window = useWindowDimensions().width;
  const [box, setBox] = useState(0);
  const view = box || window;
  const columns = useMemo(() => visible.find((s) => s.data.length)?.data[0]?.columns ?? [], [visible]);
  const need = columns.length ? columnsRowWidth(columns) : 0;
  const width = need > view ? need : 0;
  const x = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    x.value = e.contentOffset.x;
  });
  useEffect(() => {
    if (!width) x.set(0);
  }, [width, x]);
  const wide = useMemo(() => (width ? { x, view, width } : null), [width, view, x]);

  const emptyText =
    empty && blank ? (
      <Sticky>
        <Text style={[styles.empty, { color: p.muted }]}>{empty}</Text>
      </Sticky>
    ) : undefined;

  const list = (
    <SectionList
      style={width ? { width } : undefined}
      sections={visible}
      keyExtractor={(item) => item.key}
      // `key` tylko dla listy — nie w propsach wiersza (React nie pozwala na `key` w spreadzie).
      renderItem={({ item: { key: _key, ...row } }) => <TaskRow {...row} />}
      renderSectionHeader={({ section }) =>
        section.title ? (
          <View style={{ backgroundColor: p.bg }}>
            <Sticky>
              <View style={[styles.header, { borderColor: p.border }]}>
                <Text style={[styles.headerText, { color: section.tone === 'bad' ? p.bad : p.fg }]}>{section.title}</Text>
                {section.count ? <Text style={{ color: p.muted, fontSize: 12 }}>{section.count}</Text> : null}
              </View>
            </Sticky>
          </View>
        ) : null
      }
      renderSectionFooter={({ section }) => (section.footer ? <Sticky>{section.footer}</Sticky> : null)}
      ListHeaderComponent={header ? <Sticky>{header}</Sticky> : undefined}
      ListEmptyComponent={emptyText}
      ListFooterComponent={
        <>
          {visible.length && blank ? emptyText : null}
          <View style={{ height: 120 }} />
        </>
      }
      stickySectionHeadersEnabled
      // Pierwsza klatka: tyle wierszy, ile widać pod nagłówkiem (wiersz ~60 dp); reszta ekranu dochodzi
      // w następnej porcji. Każdy wiersz więcej to dłuższe otwarcie listy (`docs/WYDAJNOSC.md`).
      initialNumToRender={8}
      windowSize={11}
      keyboardShouldPersistTaps="handled"
    />
  );
  return (
    <View style={{ flex: 1, backgroundColor: p.bg }} onLayout={(e) => setBox(e.nativeEvent.layout.width)}>
      <RowsSelectable.Provider value>
        <RowsInteractive.Provider value={interactive}>
          <WideList.Provider value={wide}>
            {width ? (
              <Animated.ScrollView horizontal onScroll={onScroll} scrollEventThrottle={16} overScrollMode="never" keyboardShouldPersistTaps="handled">
                {list}
              </Animated.ScrollView>
            ) : (
              list
            )}
          </WideList.Provider>
        </RowsInteractive.Provider>
      </RowsSelectable.Provider>
      <BottomBar reorder={reorder} />
    </View>
  );
}

/** Wynik arkusza wyboru → akcja (bez zwracania wartości do `onPress`). */
const then = <T,>(choice: Promise<T>, act: (value: T) => unknown) => void choice.then((value) => void act(value));

/** Parametry ekranu szybkiego dodawania (lista, termin, rodzic, tag). */
export interface QuickAddParams {
  listId?: string;
  dueDate?: string;
  /** Godzina z dotkniętego miejsca kalendarza (z `dueDate`). */
  dueTime?: string;
  parentId?: string;
  /** Nazwa tagu dokładanego do zadania (widok tagu) — dowolna, także spoza gramatyki „@tag”. */
  tag?: string;
}

export const openQuickAdd = (params: QuickAddParams = {}) =>
  router.push({ pathname: '/quick-add', params: Object.fromEntries(Object.entries(params).filter(([, v]) => v)) } as Href);

/** Cel „+” w nagłówku zgłoszony przez ekran z fokusem (`null` — tu nie można dodawać); brak wpisu — żaden ekran listy nie ma fokusu. */
let quickAddTarget: { params: QuickAddParams | null } | undefined;
const quickAddListeners = new Set<() => void>();
const setQuickAddTarget = (next: typeof quickAddTarget) => {
  quickAddTarget = next;
  for (const listener of quickAddListeners) listener();
};
const subscribeQuickAdd = (listener: () => void) => {
  quickAddListeners.add(listener);
  return () => void quickAddListeners.delete(listener);
};

/** Dla `useFocusEffect`: zgłasza cel i zwraca sprzątanie, które nie zdejmuje celu ekranu, który zdążył przejąć fokus. */
function focusQuickAddTarget(params: QuickAddParams | null) {
  const entry = { params };
  setQuickAddTarget(entry);
  return () => {
    if (quickAddTarget === entry) setQuickAddTarget(undefined);
  };
}

export const useQuickAddTarget = () => useSyncExternalStore(subscribeQuickAdd, () => quickAddTarget);

/** „+” szybkiego dodawania w nagłówku ekranu (zamiast pływającego przycisku na dole). */
export function QuickAddHeaderButton({ onPress, label = 'Dodaj zadanie' }: { onPress: () => void; label?: string }) {
  const p = usePalette();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={6} onPress={onPress} style={({ pressed }) => [styles.headerAdd, { backgroundColor: p.accent, opacity: pressed ? 0.8 : 1 }]}>
      <Text style={[styles.headerAddText, { color: p.onAccent }]}>+</Text>
    </Pressable>
  );
}

/** „+” w nagłówku ekranu stosu (lista, tag, filtr, Zaległe, Bez terminu) — tylko gdy ekran listy zgłosił cel. */
export function StackQuickAdd() {
  const target = useQuickAddTarget();
  if (!target?.params) return null;
  const params = target.params;
  return <QuickAddHeaderButton onPress={() => openQuickAdd(params)} />;
}

/** Przy zaznaczonych — pasek operacji grupowych. */
export function BottomBar({ reorder }: { reorder?: readonly string[] }) {
  const actions = useTaskActions();
  const { selected } = actions;
  if (selected.size) return <BulkBar reorder={reorder} />;
  return null;
}

/** `bottom` — odstęp od dołu (ekran bez zakładek: + dolny inset systemu). */
export function Fab({ onPress, label = 'Dodaj zadanie', bottom = 16 }: { onPress: () => void; label?: string; bottom?: number }) {
  const p = usePalette();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.fab, { backgroundColor: p.accent, bottom, opacity: pressed ? 0.8 : 1 }]}
    >
      <Text style={[styles.fabText, { color: p.onAccent }]}>+</Text>
    </Pressable>
  );
}

/** `reorder` — widoczne wiersze drzewa z ręczną kolejnością (ekran listy): zaznaczone zadania można przesuwać (razem, z podzadaniami). */
function BulkBar({ reorder }: { reorder?: readonly string[] }) {
  const p = usePalette();
  const data = useAppData();
  const actions = useTaskActions();
  const { selected, setSelected, bulk, run, notify } = actions;
  const single = selected.size === 1 ? [...selected][0]! : null;
  // Podzadanie do jednego zaznaczonego (zaznaczyć da się tylko zadanie z listy do edycji).
  const singleTask = single ? data.tasks.find((t) => t.id === single) : undefined;
  const parent = singleTask?.kind === 'task' && canAddSubtask(data.tasks, singleTask.id) ? singleTask : null;
  const nudgeable = !!reorder?.length && [...selected].every((id) => reorder.includes(id));
  // Systemowe „Wstecz” najpierw zdejmuje zaznaczenie.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        setSelected([]);
        return true;
      });
      return () => sub.remove();
    }, [setSelected]),
  );
  const nudge = (move: TaskNudge) => {
    if (!reorder) return;
    const moving = single ? [single] : draggedRoots(data.tasks, reorder.filter((id) => selected.has(id)));
    const ops = single ? nudgeTaskOps(data.tasks, reorder, single, move) : nudgeTasksOps(data.tasks, reorder, moving, move);
    if (!ops) return notify('Tu nie można przesunąć: brak miejsca w tym kierunku albo ponad 4 poziomy zadań.');
    if (!ops.length) return;
    if (single) return void run(ops);
    // Kilka naraz — z „Cofnij”, jak przeciągnięcie zaznaczonych na webie.
    const parentId = ops.find((op) => moving.includes(op.id) && 'parent_id' in op.patch)?.patch.parent_id as string | null | undefined;
    const parent = parentId ? data.tasks.find((t) => t.id === parentId) : undefined;
    const name = plural(moving.length, ['zadanie', 'zadania', 'zadań']);
    const text = parent ? `${name} — teraz podzadania „${parent.title}”` : parentId === null ? `${name} — teraz zadania główne` : `Przesunięto ${name}`;
    void run(ops, { text, undo: treeMoveUndo(data.tasks, ops) });
  };
  // Pięć szerokich przycisków z podpisem; rzadsze akcje (i kosz — z dala od palca) w „Więcej”.
  const more = () =>
    then(
      pickOption<'tomorrow' | 'priority' | 'tag' | 'assignee' | 'delete'>(`${selected.size} zaznaczonych`, [
        { label: 'Na jutro', value: 'tomorrow' },
        { label: 'Priorytet…', value: 'priority' },
        { label: 'Tag…', value: 'tag' },
        { label: 'Odpowiedzialny…', value: 'assignee' },
        { label: '🗑 Do kosza', value: 'delete', tone: 'bad' },
      ]),
      (choice) => {
        if (choice === 'tomorrow') void bulk({ kind: 'tomorrow' });
        else if (choice === 'priority') then(pickPriority(`Priorytet: ${selected.size} zaznaczonych`), (priority) => priority && bulk({ kind: 'priority', priority }));
        else if (choice === 'tag') void bulkTag(actions, data);
        else if (choice === 'assignee') void bulkAssignee(actions, data);
        else if (choice === 'delete') void bulk({ kind: 'delete' });
      },
    );
  const items: { icon: string; label: string; a11y: string; onPress: () => void }[] = [
    { icon: '✓', label: 'Ukończ', a11y: 'Ukończ zaznaczone', onPress: () => void bulk({ kind: 'complete' }) },
    { icon: '☀', label: 'Dziś', a11y: 'Na dziś', onPress: () => void bulk({ kind: 'today' }) },
    { icon: '📅', label: 'Termin', a11y: 'Wybierz termin', onPress: () => void bulkDate(actions, data) },
    { icon: '→', label: 'Przenieś', a11y: 'Przenieś do listy', onPress: () => then(pickList(data, `Przenieś ${selected.size} zaznaczonych do`), (listId) => listId && bulk({ kind: 'move', listId })) },
    { icon: '⋯', label: 'Więcej', a11y: 'Więcej: jutro, priorytet, tag, odpowiedzialny, kosz', onPress: more },
  ];
  const bar = (
    <View style={[styles.bulk, { backgroundColor: p.card, borderColor: p.border }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Anuluj zaznaczenie" hitSlop={8} onPress={() => setSelected([])} style={styles.bulkCount}>
        <Text style={{ color: p.muted, fontSize: 16 }}>✕</Text>
        <Text style={{ color: p.fg, fontWeight: '700', fontSize: 16 }}>{selected.size}</Text>
      </Pressable>
      {items.map((item) => (
        <Pressable
          key={item.label}
          accessibilityRole="button"
          accessibilityLabel={item.a11y}
          onPress={item.onPress}
          style={({ pressed }) => [styles.bulkButton, styles.bulkItem, { backgroundColor: pressed ? p.border : 'transparent' }]}
        >
          <Text style={{ color: p.accent, fontWeight: '700', fontSize: 17 }}>{item.icon}</Text>
          <Text style={{ color: p.fg, fontSize: 11 }} numberOfLines={1} adjustsFontSizeToFit>
            {item.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
  return (
    <View style={styles.bars}>
      {nudgeable || parent ? (
        <View style={[styles.bulk, { backgroundColor: p.card, borderColor: p.border }]}>
          {nudgeable
            ? NUDGES.map(([move, label]) => (
                <Pressable key={move} accessibilityRole="button" onPress={() => nudge(move)} style={({ pressed }) => [styles.bulkButton, { backgroundColor: pressed ? p.border : 'transparent' }]}>
                  <Text style={{ color: p.accent, fontWeight: '600', fontSize: 14 }}>{label}</Text>
                </Pressable>
              ))
            : null}
          {parent ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Dodaj podzadanie do „${parent.title}”`}
              onPress={() => {
                setSelected([]);
                openQuickAdd({ parentId: parent.id });
              }}
              style={({ pressed }) => [styles.bulkButton, { flex: nudgeable ? 1.3 : 1, backgroundColor: pressed ? p.border : 'transparent' }]}
            >
              <Text style={{ color: p.accent, fontWeight: '600', fontSize: 14 }} numberOfLines={1} adjustsFontSizeToFit>
                + Podzadanie
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {bar}
    </View>
  );
}

const NUDGES: [TaskNudge, string][] = [
  ['up', '↑ wyżej'],
  ['down', '↓ niżej'],
  ['in', '⇥ w głąb'],
  ['out', '⇤ w górę'],
];

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'baseline', gap: 8, paddingHorizontal: 12, paddingTop: 14, paddingBottom: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  headerText: { fontSize: 14, fontWeight: '700' },
  empty: { textAlign: 'center', paddingVertical: 40, fontSize: 15 },
  fab: { position: 'absolute', right: 18, width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center', elevation: 5 },
  fabText: { color: '#fff', fontSize: 32, lineHeight: 34, fontWeight: '400' },
  headerAdd: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  headerAddText: { fontSize: 24, lineHeight: 26, fontWeight: '400' },
  bars: { position: 'absolute', left: 10, right: 10, bottom: 12, gap: 8 },
  bulk: { flexDirection: 'row', alignItems: 'center', borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, paddingHorizontal: 6, elevation: 6 },
  bulkCount: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 12 },
  bulkButton: { flex: 1, alignItems: 'center', paddingVertical: 12, borderRadius: 10 },
  bulkItem: { paddingVertical: 6, gap: 1 },
});
