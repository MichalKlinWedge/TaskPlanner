/**
 * Miękka blokada ukończenia na telefonie (M23, D4 — jak `lib/doc-gate.ts` na webie): zadanie „wymaga” dokumentu,
 * który nie ma jeszcze wymaganego statusu. Braki liczy core `documentGate` z lokalnej bazy (`@taskplanner/sync`
 * `readDocGate` — to samo zapytanie co na webie). Bez ekranu (widżet, powiadomienie, alarm) zadanie zostaje
 * otwarte, a powiadomienie mówi, czego brakuje, i otwiera zadanie; pytanie na ekranie — `components/doc-gate.ts`.
 * Bez expo-router: działa też w zadaniach w tle.
 */
import { docGateQuestion, type DocGateItem } from '@taskplanner/core';
import { readDocGate } from '@taskplanner/sync';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { NOTIFICATION_CENTER_CHANNEL } from './notifications';
import { localEngine } from './sync';

export async function readTaskDocGate(taskIds: readonly string[]): Promise<Map<string, DocGateItem[]>> {
  const engine = await localEngine();
  return readDocGate((sql, params) => engine.db.all(sql, params ? [...params] : []), taskIds);
}

/**
 * Ukończenie bez ekranu: braki → powiadomienie (dotknięcie otwiera zadanie) i `true` = nie kończyć.
 * Pytać nie ma kogo, a ukończenie z pominięciem braku musi być świadome.
 */
export async function blockedByDocuments(task: { id: string; title: string }): Promise<boolean> {
  const gates = await readTaskDocGate([task.id]);
  const items = gates.get(task.id);
  if (!items?.length) return false;
  if (Platform.OS === 'android') {
    const { message } = docGateQuestion([{ task, items }]);
    await Notifications.scheduleNotificationAsync({
      identifier: `docgate_${task.id}`,
      content: { title: `Nie ukończono „${task.title}”`, body: `${message} Dotknij, aby otworzyć zadanie.`, data: { taskId: task.id } },
      trigger: { channelId: NOTIFICATION_CENTER_CHANNEL },
    }).catch(() => undefined);
  }
  return true;
}
