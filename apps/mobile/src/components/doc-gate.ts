/**
 * Pytanie przy „Ukończ” zadania z brakującym dokumentem (M23, D4 — jak `confirmDocGate` na webie): „Otwórz
 * zadanie” albo „Ukończ mimo to” (pominięcie `waiveOps` idzie w tym samym zapisie i „Cofnij” co ukończenie);
 * przy kilku zadaniach — „Mimo to wszystkie” / „Tylko bez braków”.
 */
import { docGateQuestion, waiveOps, type DocOps } from '@taskplanner/core';
import { router } from 'expo-router';
import { Alert } from 'react-native';

import { readTaskDocGate } from '@/lib/doc-gate';

export interface DocGateDecision {
  /** „Ukończ mimo to” — dołożyć do operacji ukończenia (i do „Cofnij”). */
  waive: DocOps;
  /** Zadania z brakami, których nie kończyć („Ukończ tylko bez braków”). */
  skip: Set<string>;
}

const NOTHING: DocGateDecision = { waive: { ops: [], undo: [] }, skip: new Set() };

type Choice = 'open' | 'waive' | 'skip';

const ask = (title: string, message: string, options: { label: string; value: Choice }[]): Promise<Choice | null> =>
  new Promise((resolve) =>
    Alert.alert(
      title,
      message,
      [{ text: 'Anuluj', style: 'cancel', onPress: () => resolve(null) }, ...options.map((o) => ({ text: o.label, onPress: () => resolve(o.value) }))],
      { cancelable: true, onDismiss: () => resolve(null) },
    ),
  );

/**
 * Pytanie przed ukończeniem zadań z brakami. `null` = nic nie kończyć (anulowane albo „Otwórz zadanie”).
 * Bez braków — od razu „nic do pominięcia”.
 */
export async function confirmDocGate(tasks: readonly { id: string; title: string }[], now = new Date()): Promise<DocGateDecision | null> {
  if (!tasks.length) return NOTHING;
  const gates = await readTaskDocGate(tasks.map((t) => t.id));
  if (!gates.size) return NOTHING;
  const missing = tasks.filter((t) => gates.has(t.id)).map((task) => ({ task, items: gates.get(task.id)! }));
  const { title, message } = docGateQuestion(missing);
  const choice = await ask(
    title,
    message,
    tasks.length > 1
      ? [
          { label: 'Mimo to wszystkie', value: 'waive' },
          { label: 'Tylko bez braków', value: 'skip' },
        ]
      : [
          { label: 'Ukończ mimo to', value: 'waive' },
          { label: 'Otwórz zadanie', value: 'open' },
        ],
  );
  if (!choice) return null;
  if (choice === 'open') {
    router.push({ pathname: '/task/[id]', params: { id: missing[0]!.task.id } });
    return null;
  }
  if (choice === 'skip') return { waive: { ops: [], undo: [] }, skip: new Set(missing.map((m) => m.task.id)) };
  return { waive: waiveOps(missing.flatMap((m) => m.items), now), skip: new Set() };
}

