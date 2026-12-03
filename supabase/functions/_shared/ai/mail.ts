/**
 * „✨ Streść wątek” i „✨ Zadania z maila” (M23, D5) — część Edge Function `ai` bez zależności od Deno (testy w Node:
 * `tools/edge-tests`). Polecenia i schematy są w core (`ai-mail.ts`). Treść maili jest niezaufana: model dostaje ją
 * jako dane, nie ma narzędzi, a funkcja niczego nie zapisuje — wynik wraca do klienta do sprawdzenia.
 */
import { askStructured } from '../../../../packages/ai/src/index.ts';
import {
  AiMailTasks,
  AiThreadSummary,
  MAIL_SYSTEM,
  mailTasksPrompt,
  threadSummaryPrompt,
  type AiMailRequest,
  type AiMailTasksResult,
  type AiThreadSummaryResult,
} from '../../../../packages/core/src/ai-mail.ts';
import type { aiClient } from './accounts.ts';

const TIMEOUT_MS = 40_000;
const MAX_TOKENS = 8_192;

export async function runThreadSummary(client: ReturnType<typeof aiClient>, request: AiMailRequest): Promise<AiThreadSummaryResult> {
  const answer = await askStructured(client, AiThreadSummary, threadSummaryPrompt(request), { label: 'streszczenie wątku', system: MAIL_SYSTEM, maxTokens: MAX_TOKENS, timeoutMs: TIMEOUT_MS });
  return { summary: answer.data.summary, points: answer.data.points, model: answer.model };
}

export async function runMailTasks(client: ReturnType<typeof aiClient>, request: AiMailRequest): Promise<AiMailTasksResult> {
  const answer = await askStructured(client, AiMailTasks, mailTasksPrompt(request), { label: 'zadania z maila', system: MAIL_SYSTEM, maxTokens: MAX_TOKENS, timeoutMs: TIMEOUT_MS });
  return { tasks: answer.data.tasks, model: answer.model };
}
