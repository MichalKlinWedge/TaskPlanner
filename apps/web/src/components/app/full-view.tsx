"use client";

/**
 * Pełny ekran widoków z listą zadań (lista / projekt, Inbox, Dziś, Zaległe, Nadchodzące, Bez terminu, tag, zapisany
 * filtr) — jak w tablicy, karteczkach, kalendarzu i osi czasu: widok przykrywa aplikację (warstwa `fixed`,
 * przewijana), a przeglądarka — o ile pozwoli — przechodzi w tryb pełnoekranowy. Panel zadania jest poza warstwą,
 * więc otwarcie zadania (z wiersza, klawiatury, palety) z niego wychodzi; tak samo Esc, przycisk i wyłączenie
 * (`enabled = false`, np. przełączenie na tablicę, która ma własny pełny ekran).
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { useAppEnv } from "./app-env";
import { Button } from "./ui";

export interface FullView {
  full: boolean;
  enter: () => void;
  exit: () => void;
  /** Przycisk „⛶ Pełny ekran” / „✕ Zamknij pełny ekran”; `null`, gdy wyłączony. */
  button: ReactNode;
}

export function useFullView({ enabled = true, testId = "view-full", label = "Widok" }: { enabled?: boolean; testId?: string; label?: string } = {}): FullView {
  const { openTaskId } = useAppEnv();
  const [full, setFull] = useState(false);
  const [seenTask, setSeenTask] = useState(openTaskId);
  if (openTaskId !== seenTask) {
    setSeenTask(openTaskId);
    if (openTaskId && full) setFull(false);
  }
  if (full && !enabled) setFull(false);
  const enter = useCallback(() => {
    setFull(true);
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
  }, []);
  const exit = useCallback(() => setFull(false), []);
  // Wyjście z warstwy kończy też przeglądarkowy pełny ekran; Esc w nim zamyka go sam — wtedy wraca zwykły układ.
  const wasFull = useRef(false);
  useEffect(() => {
    if (wasFull.current && !full && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    wasFull.current = full;
  }, [full]);
  useEffect(() => {
    if (!full) return;
    const onChange = () => {
      if (!document.fullscreenElement) setFull(false);
    };
    // Esc bez przeglądarkowego pełnego ekranu — poza polami i okienkami.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || t.closest("input, textarea, select, [role=dialog], [role=menu]"))) return;
      e.preventDefault();
      setFull(false);
    };
    document.addEventListener("fullscreenchange", onChange);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      window.removeEventListener("keydown", onKey);
    };
  }, [full]);
  useEffect(
    () => () => {
      if (wasFull.current && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    },
    [],
  );
  const button = enabled ? (
    <Button className="ml-auto py-1 text-xs" onClick={full ? exit : enter} title={full ? "Zamknij pełny ekran (Esc)" : `${label} na cały ekran`} data-testid={testId}>
      {full ? "✕ Zamknij pełny ekran" : "⛶ Pełny ekran"}
    </Button>
  ) : null;
  return { full, enter, exit, button };
}

/**
 * Warstwa widoku: bez pełnego ekranu `contents` (układ jak dotąd), w nim własny kontener (`@container`, `--tp-pad`),
 * żeby nagłówek (`tp-view-header`) liczył prawy róg od warstwy, nie od kolumny treści.
 */
export function FullViewLayer({ view, testId = "full-view", children }: { view: FullView; testId?: string; children: ReactNode }) {
  return (
    <div className={view.full ? "@container fixed inset-0 z-[25] overflow-auto bg-[var(--background)] p-3 [--tp-pad:0px] sm:p-4" : "contents"} data-testid={testId} data-full={view.full || undefined}>
      {children}
    </div>
  );
}
