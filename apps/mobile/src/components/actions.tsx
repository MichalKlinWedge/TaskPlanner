/**
 * Akcje zadań na telefonie (jak `task-item.tsx` na webie): ukończenie z „Cofnij”, zapis operacji
 * z core (`TaskOp`) z dymkiem, zaznaczanie wielu zadań (długie przytrzymanie) i operacje grupowe
 * (`bulkTaskOps`). Wszystko idzie przez lokalną bazę (`mutate` → wiersz + outbox).
 */
import { bulkTaskOps, completeTaskOps, descendants, isOpen, localDateAt, openDescendants, plural, relativeDay, reopenTaskPatch, trashQuestion, type BulkAction, type TaskOp, type ViewTask } from '@taskplanner/core';
import * as Haptics from 'expo-haptics';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAppData } from '@/lib/app-data';
import { applyOps } from '@/lib/headless';
import { perfStart } from '@/lib/perf';
import { mutate, onRejectedOps } from '@/lib/sync';

import { confirmDocGate } from './doc-gate';
import { usePalette } from './ui';

/** „Cofnij”: operacje na zadaniach albo własna funkcja (np. przywrócenie wpisu w dzwonku). */
type Undo = TaskOp[] | (() => Promise<void> | void);

interface Toast {
  id: number;
  text: string;
  undo?: Undo;
}

export interface TaskActions {
  toggle: (task: ViewTask, opts?: { habitDone?: boolean }) => Promise<void>;
  /** Zapis operacji po kolei; z `toast` — dymek, z `undo` — także „Cofnij”. */
  run: (ops: readonly TaskOp[], toast?: { text: string; undo?: TaskOp[] }) => Promise<void>;
  /** Dymek; z `undo` — także „Cofnij”. */
  notify: (message: string, undo?: () => Promise<void> | void) => void;
  /** Zaznaczone zadania (tryb zaznaczania, gdy niepuste). */
  selected: ReadonlySet<string>;
  toggleSelected: (id: string) => void;
  setSelected: (ids: readonly string[]) => void;
  /** Akcja na zaznaczonych (z „Cofnij”); zaznaczenie zostaje, jak na webie (R-12) — zadania, które zniknęły z widoku, wypadają w `TaskSections`. */
  bulk: (action: BulkAction) => Promise<void>;
}

const ActionsContext = createContext<TaskActions | null>(null);

export function useTaskActions(): TaskActions {
  const actions = useContext(ActionsContext);
  if (!actions) throw new Error('useTaskActions poza <TaskActionsProvider>.');
  return actions;
}

export { applyOps };

/** Pytanie z dwoma odpowiedziami jako Promise. */
export const confirm = (title: string, message: string, ok = 'Tak', cancel = 'Nie'): Promise<boolean> =>
  new Promise((resolve) =>
    Alert.alert(title, message, [
      { text: cancel, style: 'cancel', onPress: () => resolve(false) },
      { text: ok, onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) }),
  );

/** „Przenieść … do kosza?” — `inside` = podzadania, które trafią tam razem z wybranymi (core `trashQuestion`). */
export const confirmTrash = (titles: readonly string[], inside = 0): Promise<boolean> => {
  const q = trashQuestion(titles, inside);
  return confirm(q.title, q.text, q.confirm, 'Anuluj');
};

/** Pytanie z dwiema odpowiedziami i „Anuluj”; `null` = anulowano albo zamknięto okno. */
export const choose = <T,>(title: string, message: string, options: [{ label: string; value: T }, { label: string; value: T }]): Promise<T | null> =>
  new Promise((resolve) =>
    Alert.alert(title, message, [
      { text: 'Anuluj', style: 'cancel', onPress: () => resolve(null) },
      ...options.map((o) => ({ text: o.label, onPress: () => resolve(o.value) })),
    ], { cancelable: true, onDismiss: () => resolve(null) }),
  );

const TASKS = ['zadanie', 'zadania', 'zadań'] as const;
const BULK_TEXT: Record<BulkAction['kind'], string> = {
  complete: 'Ukończono',
  priority: 'Zmieniono priorytet',
  today: 'Na dziś',
  tomorrow: 'Na jutro',
  date: 'Nowy termin',
  someday: 'Na kiedyś',
  move: 'Przeniesiono',
  delete: 'Do kosza',
  addTag: 'Dodano tag',
  removeTag: 'Zdjęto tag',
  assignee: 'Zmieniono odpowiedzialnego',
};

export function TaskActionsProvider({ children }: { children: ReactNode }) {
  const data = useAppData();
  const timeZone = data.settings.timeZone;
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<Toast | null>(null);
  const [rawSelected, setSelectedState] = useState<ReadonlySet<string>>(new Set());
  // Zaznaczone zadania, których już nie ma (usunięte, z innego urządzenia), wypadają z zaznaczenia.
  const selected = useMemo(() => {
    if (!rawSelected.size) return rawSelected;
    const alive = new Set(data.tasks.map((t) => t.id));
    return [...rawSelected].every((id) => alive.has(id)) ? rawSelected : new Set([...rawSelected].filter((id) => alive.has(id)));
  }, [rawSelected, data.tasks]);
  const next = useRef(0);
  const tasksRef = useRef(data.tasks);
  useEffect(() => {
    tasksRef.current = data.tasks;
  });

  useEffect(() => {
    if (!toast) return;
    // Z czytnikiem ekranu dłużej: ogłoszenie i dojście do „Cofnij” trwa.
    const timer = setTimeout(() => setToast((t) => (t?.id === toast.id ? null : t)), screenReader.current ? 25_000 : 10_000);
    return () => clearTimeout(timer);
  }, [toast]);


  // TalkBack nie ogłasza widoku z `accessibilityRole="alert"` — ogłoszenie wprost.
  const screenReader = useRef(false);
  useEffect(() => {
    void AccessibilityInfo.isScreenReaderEnabled().then((on) => (screenReader.current = on)).catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', (on: boolean) => (screenReader.current = on));
    return () => sub.remove();
  }, []);
  const show = useCallback((text: string, undo?: Undo) => {
    setToast({ id: ++next.current, text, undo });
    AccessibilityInfo.announceForAccessibility(undo ? `${text}. Można cofnąć.` : text);
  }, []);
  // Zmiana odrzucona przez serwer jest już cofnięta lokalnie — bez dymku znikałaby bez słowa.
  useEffect(() => onRejectedOps((messages) => show(`Serwer odrzucił zmianę — cofnięto ją: ${messages.join('; ')}`)), [show]);
  const fail = useCallback((e: unknown) => show(e instanceof Error ? e.message : String(e)), [show]);

  const toggle = useCallback(
    async (task: ViewTask, { habitDone }: { habitDone?: boolean } = {}) => {
      perfStart('ukończenie');
      try {
        if (task.kind === 'habit' && habitDone) {
          await applyOps(completeTaskOps(task, { now: new Date(), timeZone }).undo);
          return;
        }
        if (task.kind === 'task' && !isOpen(task)) {
          await mutate('tasks', task.id, reopenTaskPatch());
          return;
        }
        const now = new Date();
        // Seria: zamknięte podzadania wracają do „Do zrobienia” przy następnym wystąpieniu (M7).
        const result = completeTaskOps(task, { now, timeZone, subtasks: task.recurrence ? descendants(tasksRef.current, task.id) : [] });
        // M3: rodzic z otwartymi podzadaniami — „Ukończyć też podzadania?”.
        const open = task.recurrence ? [] : openDescendants(tasksRef.current, task.id);
        if (open.length && (await confirm(`Ukończyć „${task.title}”?`, `Zadanie ma ${plural(open.length, ['otwarte podzadanie', 'otwarte podzadania', 'otwartych podzadań'])}. Ukończyć też je?`))) {
          for (const child of open) {
            const done = completeTaskOps({ ...child, recurrence: null }, { now, timeZone });
            result.ops.push(...done.ops);
            result.undo.push(...done.undo);
          }
        }
        // M23: brakujący dokument — „Otwórz zadanie” / „Ukończ mimo to” (pominięcie w tym samym „Cofnij”).
        const completing = [task, ...(task.recurrence ? [] : tasksRef.current.filter((t) => result.ops.some((o) => o.table === 'tasks' && o.id === t.id && t.id !== task.id)))];
        const gate = await confirmDocGate(completing, now);
        if (!gate || gate.skip.has(task.id)) return;
        // „Tylko bez braków” (rodzic z podzadaniami): podzadania z brakami zostają otwarte.
        if (gate.skip.size) result.ops = result.ops.filter((o) => !(o.table === 'tasks' && gate.skip.has(o.id)));
        result.ops.push(...gate.waive.ops);
        result.undo.push(...gate.waive.undo);
        await applyOps(result.ops);
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
        const today = localDateAt(now, timeZone);
        show(result.nextDue ? `„${task.title}” — następny termin: ${relativeDay(result.nextDue, today)}` : `Ukończono „${task.title}”`, result.undo);
      } catch (e) {
        fail(e);
      }
    },
    [timeZone, show, fail],
  );

  const run = useCallback(
    async (ops: readonly TaskOp[], toastText?: { text: string; undo?: TaskOp[] }) => {
      try {
        await applyOps(ops);
        if (toastText) show(toastText.text, toastText.undo);
      } catch (e) {
        fail(e);
      }
    },
    [show, fail],
  );

  const toggleSelected = useCallback((id: string) => {
    void Haptics.selectionAsync().catch(() => undefined);
    setSelectedState((current) => {
      const s = new Set(current);
      if (s.has(id)) s.delete(id);
      else s.add(id);
      return s;
    });
  }, []);
  const setSelected = useCallback((ids: readonly string[]) => setSelectedState((current) => (ids.length || current.size ? new Set(ids) : current)), []);

  const bulk = useCallback(
    async (action: BulkAction) => {
      const all = tasksRef.current;
      const chosen = all.filter((t) => selected.has(t.id));
      if (!chosen.length) return;
      const now = new Date();
      // M23: ukończenie zaznaczonych z brakującymi dokumentami — jedno pytanie na całe zaznaczenie.
      let waive: { ops: TaskOp[]; undo: TaskOp[] } = { ops: [], undo: [] };
      if (action.kind === 'complete') {
        const gate = await confirmDocGate(chosen.filter(isOpen), now);
        if (!gate) return;
        waive = gate.waive;
        if (gate.skip.size) {
          const rest = chosen.filter((t) => !gate.skip.has(t.id));
          if (!rest.length) return show('Nic do ukończenia — wszystkie zaznaczone czekają na dokumenty.');
          chosen.splice(0, chosen.length, ...rest);
        }
      }
      const bulked = bulkTaskOps(chosen, all, action, { today: localDateAt(now, timeZone), now, timeZone, tagScope: { userId: data.userId, tags: data.tags } });
      const ops = [...bulked.ops, ...waive.ops];
      const undo = [...bulked.undo, ...waive.undo];
      if (!bulked.ops.length || (action.kind === 'assignee' && bulked.ops.length === (action.prepare?.length ?? 0))) return show('Nic do zmiany.');
      if (action.kind === 'delete' && !(await confirmTrash(chosen.map((t) => t.title), ops.length - chosen.length))) return;
      await run(ops, { text: `${BULK_TEXT[action.kind]}: ${plural(chosen.length, TASKS)}`, undo });
    },
    [selected, timeZone, data.userId, data.tags, run, show],
  );

  const value = useMemo(() => ({ toggle, run, notify: show, selected, toggleSelected, setSelected, bulk }), [toggle, run, show, selected, toggleSelected, setSelected, bulk]);

  const undo = async () => {
    if (!toast?.undo) return;
    const undoing = toast.undo;
    perfStart('cofnij');
    setToast(null);
    await (typeof undoing === 'function' ? Promise.resolve(undoing()) : applyOps(undoing)).catch(fail);
  };

  return (
    <ActionsContext.Provider value={value}>
      {children}
      {toast ? (
        <View pointerEvents="box-none" style={[styles.toastWrap, { bottom: insets.bottom + 150 }]}>
          <View accessibilityRole="alert" style={[styles.toast, { backgroundColor: p.fg }]}>
            <Text style={[styles.toastText, { color: p.bg }]} numberOfLines={4}>
              {toast.text}
            </Text>
            {toast.undo ? (
              <Pressable accessibilityRole="button" hitSlop={8} onPress={() => void undo()}>
                <Text style={[styles.undo, { color: p.inverseAccent }]}>Cofnij</Text>
              </Pressable>
            ) : null}
            <Pressable accessibilityRole="button" accessibilityLabel="Zamknij" hitSlop={8} onPress={() => setToast(null)}>
              <Text style={{ color: p.bg, opacity: 0.6 }}>✕</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </ActionsContext.Provider>
  );
}

const styles = StyleSheet.create({
  toastWrap: { position: 'absolute', left: 12, right: 12, alignItems: 'center' },
  toast: { flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, maxWidth: 560, elevation: 6 },
  toastText: { flexShrink: 1, fontSize: 14 },
  undo: { fontWeight: '700', fontSize: 14 },
});
