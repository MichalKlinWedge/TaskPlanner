/**
 * Import maili `.eml` do dokumentów (M23, etap D3): parsowanie MIME w przeglądarce (`postal-mime`, ta sama
 * wersja co Edge Function `inbound-email`), dokumenty z core `emailDocumentOps`, pliki (`.eml` i załączniki)
 * zwykłą kolejką plików — działa offline. Mail, który już jest w dokumentach (to samo id z Message-ID),
 * jest pomijany; mail z kosza wraca bez ponownego dodawania plików.
 */
import { emailDocumentOps, fileProblem, sha256Hex, type FolderNode, type ParsedMail, type TaskOp } from "@taskplanner/core";
import type { TabStore } from "@taskplanner/sync";
import PostalMime from "postal-mime";

export const isEmailFile = (f: File) => /\.eml$/i.test(f.name) || f.type === "message/rfc822";

export interface EmailBatch {
  ops: TaskOp[];
  undo: TaskOp[];
  /** Pliki wersji: dokument → pliki. */
  files: Map<string, { file: Blob; name: string; sha256: string }[]>;
  /** Ids nowych maili (kolejność plików). */
  added: string[];
  /** Maile, które już są (albo powtórzone w tej paczce). */
  skipped: number;
  problems: string[];
}

export async function prepareEmailImport(store: TabStore, files: readonly File[], folder: FolderNode, workspaceId: string): Promise<EmailBatch> {
  const batch: EmailBatch = { ops: [], undo: [], files: new Map(), added: [], skipped: 0, problems: [] };
  const seen = new Set<string>();
  for (const file of files) {
    const raw = await file.arrayBuffer();
    const sha256 = await sha256Hex(raw);
    let mail: ParsedMail;
    try {
      mail = (await PostalMime.parse(raw)) as ParsedMail;
    } catch {
      batch.problems.push(`„${file.name}” nie jest poprawnym mailem.`);
      continue;
    }
    const made = emailDocumentOps(mail, { folder, workspaceId, file: { name: file.name, sha256 } });
    if (seen.has(made.id)) {
      batch.skipped++;
      continue;
    }
    seen.add(made.id);
    const [existing] = await store.query<{ deleted_at: string | null }>("select deleted_at from documents where id = ?", [made.id]);
    if (existing && !existing.deleted_at) {
      batch.skipped++;
      continue;
    }
    batch.ops.push(...made.ops);
    batch.undo.push(...made.undo);
    batch.added.push(made.id);
    for (const f of made.files) {
      const [has] = await store.query<{ n: number }>("select count(*) as n from document_versions where document_id = ? and deleted_at is null", [f.documentId]);
      if (Number(has?.n ?? 0) > 0) continue;
      const part = f.part === null ? null : mail.attachments?.[f.part];
      const blob = part ? new Blob([part.content as BlobPart], { type: f.mime }) : new Blob([raw], { type: "message/rfc822" });
      const problem = fileProblem({ name: f.name, mime: f.mime, size: blob.size });
      if (problem) {
        batch.problems.push(problem);
        continue;
      }
      const entry = { file: blob, name: f.name, sha256: part ? await sha256Hex(await blob.arrayBuffer()) : sha256 };
      batch.files.set(f.documentId, [...(batch.files.get(f.documentId) ?? []), entry]);
    }
  }
  // Folder projektu zakładany raz.
  batch.ops = [...new Map(batch.ops.map((o) => [`${o.table}:${o.id}`, o])).values()];
  return batch;
}

/** Cały mail z pliku wersji (podgląd treści). */
export async function parseEmailBlob(blob: Blob): Promise<ParsedMail> {
  return (await PostalMime.parse(await blob.arrayBuffer())) as ParsedMail;
}
