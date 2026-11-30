"use client";

/** Zębatka w nagłówku: menu „Ustawienia” / „Współpracownicy” / „Przestrzenie” (zamiast linków w pasku bocznym). */
import { useEffect, useRef, useState } from "react";

import { routeHash, useRoute, type Route } from "@/lib/route";

const ITEMS: { route: Route; icon: string; label: string }[] = [
  { route: { view: "settings" }, icon: "⚙️", label: "Ustawienia" },
  { route: { view: "people" }, icon: "👥", label: "Współpracownicy" },
  { route: { view: "manage" }, icon: "🗂️", label: "Przestrzenie" },
];

export function SettingsMenu() {
  const [route] = useRoute();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const active = ITEMS.some((i) => i.route.view === route.view);

  useEffect(() => {
    if (!open) return;
    const items = () => [...(box.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    items()[0]?.focus();
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        button.current?.focus();
        return;
      }
      if (e.key === "Tab") return setOpen(false);
      const list = items();
      const at = list.indexOf(document.activeElement as HTMLElement);
      const next = e.key === "ArrowDown" ? at + 1 : e.key === "ArrowUp" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : null;
      if (next === null || !list.length) return;
      e.preventDefault();
      e.stopPropagation();
      list[(next + list.length) % list.length]?.focus();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Ustawienia"
        title="Ustawienia"
        className={`rounded px-1 text-base outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${active || open ? "opacity-100" : "opacity-70 hover:opacity-100"}`}
        data-testid="settings-menu"
      >
        <span aria-hidden>⚙️</span>
      </button>
      {open ? (
        <div role="menu" aria-label="Ustawienia" className="absolute top-full right-0 z-40 mt-2 w-52 rounded-lg border border-[var(--line)] bg-[var(--surface)] py-1 text-sm shadow-xl">
          {ITEMS.map((i) => {
            const current = i.route.view === route.view;
            return (
              <a
                key={i.route.view}
                href={routeHash(i.route)}
                role="menuitem"
                aria-current={current ? "page" : undefined}
                onClick={() => setOpen(false)}
                className={`flex items-center gap-2 px-3 py-1.5 outline-none hover:bg-[var(--hover)] focus-visible:bg-[var(--hover)] ${current ? "font-medium text-[var(--accent)]" : ""}`}
              >
                <span aria-hidden className="w-5 text-center">
                  {i.icon}
                </span>
                {i.label}
              </a>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
