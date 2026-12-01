"use client";

/**
 * Pole Markdown wspólne dla opisu zadania i komentarzy: przyciski formatowania (core `markdownEdit`, skróty
 * Ctrl+B/I/K), Enter kontynuuje listę, wklejanie z formatowaniem (core `htmlToMarkdown`): przycisk „📋” czyta
 * schowek, a po zwykłym Ctrl+V sformatowanego tekstu pod polem jest „Zamień na Markdown”.
 */
import {
  htmlToMarkdown,
  MARKDOWN_SHORTCUTS,
  markdownContinueList,
  markdownEdit,
  markdownPaste,
  type MarkdownAction,
  type MarkdownTextEdit,
  type PastedMarkdown,
} from "@taskplanner/core";
import { useState, type ClipboardEvent as ReactClipboardEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";

import { Button, IconButton } from "./ui";

/** Przyciski formatowania nad polem Markdown (grupy rozdziela `sep`). */
const FORMAT_BUTTONS: { action: MarkdownAction; label: string; icon: ReactNode; sep?: true }[] = [
  { action: "bold", label: "Pogrubienie (Ctrl+B)", icon: <b>B</b> },
  { action: "italic", label: "Kursywa (Ctrl+I)", icon: <i className="font-serif">I</i> },
  { action: "strike", label: "Przekreślenie", icon: <s>S</s> },
  { action: "heading", label: "Nagłówek", icon: <b>H</b> },
  { action: "quote", label: "Cytat", icon: "❝", sep: true },
  { action: "code", label: "Kod (kilka linii = blok kodu)", icon: <span className="font-mono text-[11px]">{"</>"}</span> },
  { action: "link", label: "Link (Ctrl+K)", icon: "🔗" },
  { action: "bullet", label: "Lista punktowana", icon: "•", sep: true },
  { action: "numbered", label: "Lista numerowana", icon: <span className="text-[11px]">1.</span> },
  { action: "task", label: "Lista zadań", icon: "☑" },
  { action: "table", label: "Tabela", icon: "▦", sep: true },
  { action: "rule", label: "Linia pozioma", icon: "―" },
];

/** Podmiana w polu tekstowym przez `insertText` — zostaje w historii „Cofnij” (Ctrl+Z) przeglądarki. */
export function applyTextEdit(area: HTMLTextAreaElement, edit: MarkdownTextEdit, setText: (text: string) => void) {
  area.focus();
  area.setSelectionRange(edit.from, edit.to);
  const done = edit.insert ? document.execCommand("insertText", false, edit.insert) : edit.from === edit.to || document.execCommand("delete");
  if (!done) {
    area.setRangeText(edit.insert, edit.from, edit.to);
    setText(area.value);
  }
  area.setSelectionRange(edit.selStart, edit.selEnd);
}

/**
 * Obsługa pola Markdown: `area` = ref podpięty pod `<textarea>`, `onKeyDown` / `onPaste` dla niego, `toolbar` z przyciskami
 * formatowania i `pasteBar` pod polem. `onFiles` — sam plik / obraz w schowku (bez tekstu); bez niego zwykłe wklejanie.
 */
export function useMarkdownInput(
  area: RefObject<HTMLTextAreaElement | null>,
  setText: (text: string) => void,
  { onFiles, testId }: { onFiles?: (files: File[]) => void; testId?: string } = {},
) {
  // Ostatnio wklejony tekst, który da się zamienić na Markdown — do pierwszej zmiany treści.
  const [pasted, setPasted] = useState<{ text: string; from: number; to: number; result: PastedMarkdown } | null>(null);
  const [pasteNote, setPasteNote] = useState<string | null>(null);

  const format = (action: MarkdownAction) => {
    const el = area.current;
    if (el) applyTextEdit(el, markdownEdit(el.value, el.selectionStart, el.selectionEnd, action), setText);
  };
  const insertText = (el: HTMLTextAreaElement, from: number, to: number, insert: string) =>
    applyTextEdit(el, { from, to, insert, selStart: from + insert.length, selEnd: from + insert.length }, setText);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && MARKDOWN_SHORTCUTS[e.key.toLowerCase()]) {
      e.preventDefault();
      format(MARKDOWN_SHORTCUTS[e.key.toLowerCase()]!);
    } else if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !e.nativeEvent.isComposing && el.selectionStart === el.selectionEnd) {
      const edit = markdownContinueList(el.value, el.selectionStart);
      if (edit) {
        e.preventDefault();
        applyTextEdit(el, edit, setText);
      }
    }
  };

  const onPaste = (e: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    setPasteNote(null);
    setPasted(null);
    // Sam obraz / plik w schowku (zrzut ekranu, „Kopiuj obraz”); Word i Excel dokładają obraz do tekstu — wtedy tekst.
    const clipFiles = [...e.clipboardData.files];
    if (onFiles && clipFiles.length && !e.clipboardData.getData("text/plain").trim()) {
      e.preventDefault();
      onFiles(clipFiles);
      return;
    }
    const html = e.clipboardData.getData("text/html");
    const result = html ? htmlToMarkdown(html) : null;
    const plain = e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
    if (!result?.formatted || !plain) return;
    e.preventDefault();
    const from = Math.min(el.selectionStart, el.selectionEnd);
    insertText(el, from, Math.max(el.selectionStart, el.selectionEnd), plain);
    setPasted({ text: el.value, from, to: from + plain.length, result });
  };
  const convertPasted = () => {
    const el = area.current;
    if (el && pasted && el.value === pasted.text) applyTextEdit(el, markdownPaste(el.value, pasted.from, pasted.to, pasted.result), setText);
    setPasted(null);
  };
  const pasteFormatted = async () => {
    const el = area.current;
    if (!el) return;
    setPasteNote(null);
    setPasted(null);
    let html = "";
    let plain = "";
    try {
      // Chrome: bez czyszczenia HTML zostają listy Worda; inne przeglądarki pomijają opcję.
      const read = navigator.clipboard.read as (options?: { unsanitized: string[] }) => Promise<ClipboardItem[]>;
      for (const item of await read.call(navigator.clipboard, { unsanitized: ["text/html"] })) {
        if (!html && item.types.includes("text/html")) html = await (await item.getType("text/html")).text();
        if (!plain && item.types.includes("text/plain")) plain = await (await item.getType("text/plain")).text();
      }
    } catch {
      setPasteNote("Przeglądarka nie dała dostępu do schowka — wklej przez Ctrl+V, a potem wybierz „Zamień na Markdown” pod polem.");
      return;
    }
    // Okno zgody mogło zabrać fokus, a w tym czasie pole mogło zniknąć.
    if (!el.isConnected) return;
    const result = html ? htmlToMarkdown(html) : null;
    // Bez formatowania lepszy jest zwykły tekst (np. skopiowane źródło Markdown — bez ukośników).
    if (result && (result.formatted || !plain)) applyTextEdit(el, markdownPaste(el.value, el.selectionStart, el.selectionEnd, result), setText);
    else if (plain) insertText(el, el.selectionStart, el.selectionEnd, plain.replace(/\r\n?/g, "\n"));
    else setPasteNote("W schowku nie ma tekstu.");
  };

  /** Przyciski formatowania w jednym wierszu, `end` na końcu; `wide` = szersze przyciski i odstępy (pełny ekran). */
  const toolbar = (label: string, end?: ReactNode, wide = false) => {
    const iconClass = wide ? "shrink-0" : "w-6! shrink-0";
    const sepClass = wide ? "mx-1" : "mx-0.5";
    return (
      <div className="flex grow items-center" role="toolbar" aria-label={label}>
        {FORMAT_BUTTONS.map((b) => (
          <span key={b.action} className="contents">
            {b.sep ? <span aria-hidden className={`${sepClass} h-4 w-px shrink-0 bg-[var(--line)]`} /> : null}
            {/* `mousedown` bez domyślnej akcji: pole nie traci fokusu (ani zaznaczenia) przy kliknięciu. */}
            <IconButton label={b.label} className={iconClass} onMouseDown={(e) => e.preventDefault()} onClick={() => format(b.action)}>
              {b.icon}
            </IconButton>
          </span>
        ))}
        <span aria-hidden className={`${sepClass} h-4 w-px shrink-0 bg-[var(--line)]`} />
        <IconButton label="Wklej z formatowaniem (zamiana na Markdown)" className={iconClass} onMouseDown={(e) => e.preventDefault()} onClick={() => void pasteFormatted()}>
          📋
        </IconButton>
        <span className="flex-1" />
        {end}
      </div>
    );
  };

  /** Podpowiedź po wklejeniu pod polem (`text` = obecna treść pola; `hidden` np. w podglądzie). */
  const pasteBar = (text: string, hidden = false) => {
    const offer = pasted?.text === text;
    if (hidden || (!offer && !pasteNote)) return null;
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]" role="status" data-testid={testId}>
        <span>{offer ? "Wklejono zwykły tekst." : pasteNote}</span>
        {offer ? (
          <Button className="px-2 py-0.5 text-xs" onMouseDown={(e) => e.preventDefault()} onClick={convertPasted}>
            Zamień na Markdown
          </Button>
        ) : null}
        <IconButton
          label="Ukryj"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setPasted(null);
            setPasteNote(null);
          }}
        >
          ✕
        </IconButton>
      </div>
    );
  };

  return { format, onKeyDown, onPaste, toolbar, pasteBar };
}

/** Przełącznik „Markdown | Podgląd”. */
export function MarkdownModeSwitch({ preview, onChange, label }: { preview: boolean; onChange: (preview: boolean) => void; label: string }) {
  return (
    <div className="inline-flex shrink-0 rounded-md border border-[var(--line)] p-0.5 text-xs" role="group" aria-label={label}>
      {([false, true] as const).map((p) => (
        <button
          key={String(p)}
          type="button"
          aria-pressed={preview === p}
          onClick={() => onChange(p)}
          className={`rounded px-2 py-0.5 ${preview === p ? "bg-[var(--accent)] text-white" : "text-[var(--muted)] hover:bg-[var(--hover)]"}`}
        >
          {p ? "Podgląd" : "Markdown"}
        </button>
      ))}
    </div>
  );
}
