"use client";

/** Markdown tylko do odczytu — podgląd opisu (edytor, podgląd zadania) i komentarzy. */
import { TaskItem } from "@tiptap/extension-list";
import { EditorContent, useEditor } from "@tiptap/react";
import { attachmentRefId } from "@taskplanner/core";
import { useEffect, useRef, useState } from "react";

import { DescriptionImage, descriptionExtensions, descriptionMarkdown } from "@/lib/editor";

import { useDescriptionFiles } from "./attachments";

const PREVIEW_CLASS =
  "text-sm [&_.tiptap]:outline-none [&_p]:my-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_blockquote]:border-l-4 [&_blockquote]:pl-3 [&_pre]:bg-black/10 [&_pre]:p-2 [&_code]:rounded [&_code]:bg-black/10 [&_code]:px-1 [&_h1]:mt-2 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:mt-2 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:mt-1 [&_h3]:font-semibold [&_a]:text-[var(--accent)] [&_a]:underline [&_hr]:my-2 [&_hr]:border-[var(--line)] [&_ul[data-type=taskList]]:list-none [&_ul[data-type=taskList]]:pl-0 [&_ul[data-type=taskList]_li]:flex [&_ul[data-type=taskList]_li]:items-start [&_ul[data-type=taskList]_li]:gap-2 [&_ul[data-type=taskList]_label]:mt-1.5 [&_ul[data-type=taskList]_p]:my-0.5 [&_li[data-checked=true]>div]:text-[var(--muted)] [&_li[data-checked=true]>div]:line-through [&_table]:my-2 [&_table]:border-collapse [&_td]:border [&_td]:border-[var(--line)] [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-[var(--line)] [&_th]:bg-[var(--hover)] [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold [&_td_p]:my-0 [&_th_p]:my-0 [&_.tp-md-image]:inline-block [&_.tp-md-image]:max-w-full [&_.tp-md-image]:align-bottom [&_.tp-md-image_img]:my-1 [&_.tp-md-image_img]:max-h-[32rem] [&_.tp-md-image_img]:max-w-full [&_.tp-md-image_img]:rounded [&_.tp-md-image_img]:border [&_.tp-md-image_img]:border-[var(--line)] [&_.tp-md-image[data-state]:not([data-state=shown])]:text-xs [&_.tp-md-image[data-state]:not([data-state=shown])]:text-[var(--muted)]";

type Files = Pick<ReturnType<typeof useDescriptionFiles>, "resolve" | "open">;

/**
 * Rozszerzenia podglądu: obrazy z załączników przez `files` (stałe funkcje — edytor powstaje raz);
 * `checkable` — pola list zadań klikalne mimo trybu tylko do odczytu (zmianę zapisuje `onToggleCheckbox`, nie TipTap).
 */
function previewExtensions(files: Files, checkable: boolean) {
  const skip = new Set(["image", ...(checkable ? ["taskItem"] : [])]);
  return [
    ...descriptionExtensions.filter((e) => !skip.has(e.name)),
    DescriptionImage.configure({ resolve: files.resolve, open: files.open }),
    ...(checkable ? [TaskItem.configure({ nested: true, onReadOnlyChecked: () => true })] : []),
  ];
}

/**
 * Markdown opisu wyrenderowany przez TipTap tylko do odczytu (ten sam GFM co wcześniej w edytorze).
 * `onToggleCheckbox(index, total)` — kliknięte pole listy zadań (kolejne w podglądzie, z `total` wszystkich);
 * `false` = nie zapisano, pole wraca do poprzedniego stanu. `label` / `testId` / `empty` — domyślnie dla opisu.
 */
export function MarkdownPreview({
  markdown,
  onEdit,
  onToggleCheckbox,
  label = "Podgląd opisu",
  testId = "description-preview",
  empty = "Brak opisu.",
}: {
  markdown: string;
  onEdit?: () => void;
  onToggleCheckbox?: (index: number, total: number) => boolean;
  label?: string;
  testId?: string;
  empty?: string;
}) {
  const checkable = !!onToggleCheckbox;
  const toggle = useRef(onToggleCheckbox);
  useEffect(() => {
    toggle.current = onToggleCheckbox;
  });
  const box = useRef<HTMLDivElement>(null);
  const files = useDescriptionFiles(markdown);
  const { resolve, open } = files;
  useEffect(() => {
    const root = box.current;
    if (!root) return;
    // Link do pliku z opisu (`[nazwa.pdf](attachment:<id>)`) otwiera podgląd pliku.
    const onClick = (e: MouseEvent) => {
      const link = e.target instanceof Element ? e.target.closest("a[href]") : null;
      const id = attachmentRefId(link?.getAttribute("href"));
      if (!id) return;
      e.preventDefault();
      open(id);
    };
    root.addEventListener("click", onClick);
    return () => root.removeEventListener("click", onClick);
  }, [open]);
  useEffect(() => {
    const root = box.current;
    if (!root || !checkable) return;
    // Po obsłudze TipTapa (pole już przełączone): które to pole — z kolejności w podglądzie.
    const onChange = (e: Event) => {
      const input = e.target;
      if (!(input instanceof HTMLInputElement) || input.type !== "checkbox") return;
      const all = [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
      if (!toggle.current?.(all.indexOf(input), all.length)) input.checked = !input.checked;
    };
    root.addEventListener("change", onChange);
    return () => root.removeEventListener("change", onChange);
  }, [checkable]);
  const [extensions] = useState(() => previewExtensions({ resolve, open }, checkable));
  const editor = useEditor({
    extensions,
    content: "",
    immediatelyRender: false,
    editable: false,
    editorProps: { attributes: { "aria-label": label } },
  });
  // Plik z opisu pojawił się lokalnie (wysłany, zsynchronizowany) albo zniknął: obrazy rysują się od nowa.
  const shownFiles = useRef(files.key);
  useEffect(() => {
    const changed = shownFiles.current !== files.key;
    shownFiles.current = files.key;
    if (editor && (changed || descriptionMarkdown(editor).trim() !== markdown.trim())) editor.commands.setContent(markdown, { contentType: "markdown" });
  }, [editor, markdown, files.key]);
  return (
    <>
      <div ref={box} className={PREVIEW_CLASS} onDoubleClick={onEdit} title={onEdit ? "Dwuklik — edycja Markdown" : undefined} data-testid={testId}>
        {markdown.trim() ? <EditorContent editor={editor} /> : <p className="text-[var(--muted)]">{empty}</p>}
      </div>
      {files.dialog}
    </>
  );
}
