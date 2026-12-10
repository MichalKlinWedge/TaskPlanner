"use client";

import { useCallback, useEffect, useState } from "react";

import { connectDrive, driveAccounts, driveCall, pickDriveFiles, type DriveAccount, type PickedFile } from "@/lib/drive";

const QUESTIONS = [
  "1. Plik wybrany w Pickerze (token z przeglądarki) — czy serwer go odczyta swoim tokenem? → „Metadane (serwer)” przy wybranym pliku.",
  "2. Czy `changes.list` przy samym `drive.file` pokazuje zmiany wybranych plików i jak szybko dochodzi powiadomienie? → „Start” → edycja pliku w Google → „Pobierz zmiany” / kanał (tylko chmura, HTTPS).",
  "3. Wybrany folder → czy widać pliki, które już w nim były? → wybierz folder, „Pliki w folderze”.",
  "4. Czy każda edycja Google Doc zmienia `headRevisionId` / `version`? → „Rewizje” przed i po kilku edycjach.",
  "5. Ekran zgody z samym `drive.file` — czy jest ostrzeżenie „niezweryfikowana aplikacja”? → „Połącz Dysk”, zanotuj.",
];

const btn = "rounded-md border border-[var(--line)] px-2 py-1 text-sm hover:bg-[var(--hover)] disabled:opacity-50";

/** Etap G1 (PoC): połączenie Dysku Google z `drive.file`, Picker i odpowiedzi na pytania z planu. Tylko w trybie deweloperskim. */
export function DriveLab() {
  const [accounts, setAccounts] = useState<DriveAccount[]>([]);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [picked, setPicked] = useState<PickedFile[]>([]);
  const [result, setResult] = useState<{ label: string; ms: number; value: unknown } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("Task Planner — próba G1");

  const reload = useCallback(async () => {
    try {
      const list = await driveAccounts();
      setAccounts(list);
      setAccountId((id) => (id && list.some((a) => a.id === id) ? id : (list[0]?.id ?? null)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    // Odczyt od razu i co 10 s (dziennik powiadomień zmienia serwer).
    const first = window.setTimeout(() => void reload(), 0);
    const timer = window.setInterval(() => void reload(), 10_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [reload]);

  const account = accounts.find((a) => a.id === accountId) ?? null;

  const run = async (label: string, work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    const started = performance.now();
    try {
      const value = await work();
      setResult({ label, ms: Math.round(performance.now() - started), value });
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const call = (label: string, path: string, body: Record<string, unknown> = {}) => run(label, () => driveCall(path, { accountId, ...body }));

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-4 p-6 text-sm">
      <h1 className="text-xl font-semibold">Dysk Google — PoC G1</h1>
      <ul className="list-none space-y-1 text-[var(--muted)]">
        {QUESTIONS.map((q) => (
          <li key={q}>{q}</li>
        ))}
      </ul>

      <section className="flex flex-wrap items-center gap-2">
        <button type="button" className={btn} onClick={() => void run("Połącz", () => connectDrive(window.location.href.split("?")[0]!))}>
          Połącz Dysk
        </button>
        {accounts.length ? (
          <select className="rounded-md border border-[var(--line)] bg-transparent px-2 py-1" value={accountId ?? ""} onChange={(e) => setAccountId(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.email} · {a.status}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-[var(--muted)]">Brak połączonego konta.</span>
        )}
        {account ? (
          <button type="button" className={btn} disabled={busy} onClick={() => void call("Odłącz", "accounts/delete")}>
            Odłącz
          </button>
        ) : null}
      </section>
      {account ? (
        <p className="text-[var(--muted)]">
          Zakresy: {account.scopes.join(" ")}
          {account.last_error ? ` · błąd: ${account.last_error}` : ""}
        </p>
      ) : null}

      {account ? (
        <>
          <section className="flex flex-col gap-2">
            <h2 className="font-semibold">Pliki</h2>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={btn}
                disabled={busy}
                onClick={() =>
                  void run("Picker", async () => {
                    const files = await pickDriveFiles(account.id);
                    if (files) setPicked((old) => [...files, ...old.filter((o) => !files.some((f) => f.id === o.id))]);
                    return files;
                  })
                }
              >
                Wybierz w Pickerze
              </button>
              <input className="min-w-56 flex-1 rounded-md border border-[var(--line)] bg-transparent px-2 py-1" value={name} onChange={(e) => setName(e.target.value)} aria-label="Nazwa nowego pliku" />
              {(["document", "spreadsheet", "folder"] as const).map((kind) => (
                <button key={kind} type="button" className={btn} disabled={busy} onClick={() => void call(`Utwórz ${kind}`, "files/create", { name, kind })}>
                  + {kind === "document" ? "Dokument" : kind === "spreadsheet" ? "Arkusz" : "Folder"}
                </button>
              ))}
            </div>
            <ul className="flex flex-col gap-1">
              {picked.map((f) => (
                <li key={f.id} className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--line)] px-2 py-1">
                  <a href={f.url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate hover:underline">
                    {f.name}
                  </a>
                  <span className="text-xs text-[var(--muted)]">{f.mimeType}</span>
                  <button type="button" className={btn} disabled={busy} onClick={() => void call(`Metadane ${f.name}`, "files/get", { fileId: f.id })}>
                    Metadane (serwer)
                  </button>
                  <button type="button" className={btn} disabled={busy} onClick={() => void call(`Rewizje ${f.name}`, "files/revisions", { fileId: f.id })}>
                    Rewizje
                  </button>
                  {f.mimeType === "application/vnd.google-apps.folder" ? (
                    <button type="button" className={btn} disabled={busy} onClick={() => void call(`Pliki w ${f.name}`, "files/children", { folderId: f.id })}>
                      Pliki w folderze
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>

          <section className="flex flex-col gap-2">
            <h2 className="font-semibold">Zmiany</h2>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={btn} disabled={busy} onClick={() => void call("Start", "changes/start")}>
                Start
              </button>
              <button type="button" className={btn} disabled={busy || !account.changes_token} onClick={() => void call("Zmiany", "changes/list")}>
                Pobierz zmiany
              </button>
              <button type="button" className={btn} disabled={busy || !account.changes_token} onClick={() => void call("Kanał", "changes/watch", { ttlSeconds: 3600 })}>
                Kanał (1 h)
              </button>
              <button type="button" className={btn} disabled={busy || !account.channel} onClick={() => void call("Stop kanału", "changes/stop")}>
                Stop kanału
              </button>
              <span className="text-[var(--muted)]">{account.channel ? `kanał do ${new Date(account.channel.expiration).toLocaleString("pl")}` : "bez kanału"}</span>
            </div>
            <Log title="Powiadomienia (najnowsze u góry)" rows={account.sync_state.notifications} />
            <Log title="Zmiany (najnowsze u góry)" rows={account.sync_state.changes} />
          </section>
        </>
      ) : null}

      {error ? <p className="text-[var(--danger)]">{error}</p> : null}
      {result ? (
        <section>
          <h2 className="font-semibold">
            {result.label} — {result.ms} ms
          </h2>
          <pre className="max-h-96 overflow-auto rounded-md bg-[var(--hover)] p-2 text-xs">{JSON.stringify(result.value, null, 2)}</pre>
        </section>
      ) : null}
    </main>
  );
}

function Log({ title, rows }: { title: string; rows: Record<string, unknown>[] | undefined }) {
  return (
    <details open={!!rows?.length}>
      <summary className="cursor-pointer">
        {title}: {rows?.length ?? 0}
      </summary>
      <pre className="max-h-64 overflow-auto rounded-md bg-[var(--hover)] p-2 text-xs">{(rows ?? []).map((r) => JSON.stringify(r)).join("\n")}</pre>
    </details>
  );
}
