/**
 * Edytor opisu zadania (SPECYFIKACJA M5, D4): Markdown (GFM) jako format zapisu.
 * Wspólne dla edytora w MVP-2 i sprawdzenia w PoC-5.
 */
import { attachmentRefId } from "@taskplanner/core";
import type { Editor } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";

/** Adres obrazu z załącznika (`attachment:<id>`); `null` = pliku nie ma (usunięty, jeszcze nie zsynchronizowany). */
export type ResolveAttachment = (id: string) => Promise<string | null>;

export interface DescriptionImageOptions {
  resolve: ResolveAttachment | null;
  /** Kliknięty obraz z załącznika — podgląd w oknie. */
  open: ((id: string) => void) | null;
}

/**
 * Obraz w opisie: `![podpis](attachment:<id>)` (plik wklejony / upuszczony w polu opisu, adres z
 * `resolve` — kolejka plików albo Storage, też offline) albo `![podpis](https://…)`. Inne adresy
 * (np. `data:`) zostają podpisem. W tekście (inline), jak w GFM.
 */
export const DescriptionImage = Image.extend<DescriptionImageOptions & { inline: boolean; allowBase64: boolean; HTMLAttributes: Record<string, unknown>; resize: false }>({
  addOptions() {
    return { inline: true, allowBase64: false, HTMLAttributes: {}, resize: false, resolve: null, open: null };
  },
  // Bez widoku węzła (np. pierwsze rysowanie, zanim edytor trafi do DOM) przeglądarka nie może dostać
  // `src="attachment:…"` — próbowałaby go pobrać (ERR_UNKNOWN_URL_SCHEME).
  renderHTML({ HTMLAttributes }) {
    const { src, ...rest } = HTMLAttributes as { src?: unknown };
    const id = attachmentRefId(typeof src === "string" ? src : null);
    return ["img", id ? { ...rest, "data-attachment-id": id } : HTMLAttributes];
  },
  addNodeView() {
    const { resolve, open } = this.options;
    return ({ node }) => {
      const dom = document.createElement("span");
      dom.className = "tp-md-image";
      const src = String(node.attrs.src ?? "");
      const alt = String(node.attrs.alt ?? "").trim();
      const id = attachmentRefId(src);
      let alive = true;
      const note = (text: string) => {
        dom.dataset.state = "missing";
        dom.replaceChildren(document.createTextNode(`🖼 ${alt || "obraz"}${text ? ` — ${text}` : ""}`));
      };
      const show = (url: string) => {
        const img = document.createElement("img");
        img.alt = alt;
        img.title = alt;
        img.loading = "lazy";
        if (!id) img.referrerPolicy = "no-referrer";
        img.onerror = () => alive && note("nie udało się wyświetlić");
        if (id && open) {
          img.style.cursor = "zoom-in";
          img.addEventListener("click", () => open(id));
        }
        img.src = url;
        dom.dataset.state = "shown";
        dom.replaceChildren(img);
      };
      if (id && resolve) {
        note("wczytywanie…");
        dom.dataset.state = "loading";
        resolve(id).then(
          (url) => alive && (url ? show(url) : note("brak pliku")),
          (e: unknown) => alive && note(e instanceof Error ? e.message : "brak pliku"),
        );
      } else if (/^https?:\/\//i.test(src)) show(src);
      else note("");
      return {
        dom,
        destroy: () => {
          alive = false;
        },
      };
    };
  },
});

export const descriptionExtensions = [
  // `attachment:<id>` — link do pliku z opisu (otwiera go podgląd, nie przeglądarka).
  StarterKit.configure({ link: { autolink: true, openOnClick: false, isAllowedUri: (url, ctx) => ctx.defaultValidate(url) || attachmentRefId(url) !== null } }),
  TaskList,
  TaskItem.configure({ nested: true }),
  // Tabele GFM (przycisk „Tabela” w polu opisu); bez zmiany szerokości kolumn — podgląd jest tylko do odczytu.
  TableKit.configure({ table: { resizable: false } }),
  DescriptionImage,
  Markdown,
];

/**
 * Markdown opisu z edytora. Link, którego tekst jest jego adresem, zapisuje się goło
 * (`https://…`, GFM i tak robi z niego link) — TipTap pisze `[https://…](https://…)`, a marki
 * renderują się z zastępnikiem zamiast tekstu, więc poprawka jest na gotowym tekście.
 */
export function descriptionMarkdown(editor: Editor): string {
  return editor.getMarkdown().replace(/\[(https?:\/\/[^\]\s]+)\]\(\1\)/g, "$1");
}
