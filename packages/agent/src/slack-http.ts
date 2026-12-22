/** The one way to call Slack's Web API. No imports, so both bots and the site can use it. */

const TIMEOUT_MS = 10_000;

export type SlackCall = <T>(method: string, body: Record<string, unknown>, form?: boolean) => Promise<T>;

/** `form`: Slack's read methods (conversations.replies) reject JSON bodies with invalid_arguments. */
export function slackCaller(token: string, fetchImpl: typeof fetch = fetch, timeoutMs = TIMEOUT_MS): SlackCall {
  return async <T>(method: string, body: Record<string, unknown>, form = false): Promise<T> => {
    const res = await fetchImpl(`https://slack.com/api/${method}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8' },
      body: form ? new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v)])).toString() : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))) as T & { ok: boolean; error?: string };
    if (!json.ok) throw new Error(`Slack ${method}: ${json.error}`);
    return json;
  };
}

export interface ThreadPage<M> {
  messages: M[];
  response_metadata?: { next_cursor?: string };
}

/** Every message of a thread, oldest first. Slack returns them in pages, so the newest is on the last one. */
export async function wholeThread<M>(call: SlackCall, channel: string, ts: string): Promise<M[]> {
  const out: M[] = [];
  let cursor: string | undefined;
  do {
    const page = await call<ThreadPage<M>>('conversations.replies', { channel, ts, limit: 200, ...(cursor ? { cursor } : {}) }, true);
    out.push(...page.messages);
    cursor = page.response_metadata?.next_cursor || undefined;
  } while (cursor);
  return out;
}

/** The thread with the message that started this turn, also when Slack does not return it (yet). */
export const withAsked = <M extends { ts: string }>(thread: M[], asked: M): M[] =>
  thread.some((m) => m.ts === asked.ts) ? thread : [...thread.filter((m) => Number(m.ts) < Number(asked.ts)), asked];

/** Slack user ids in an environment variable, separated by commas or spaces. */
export const allowlist = (v: string | undefined) => new Set((v ?? '').split(/[\s,]+/).filter(Boolean));
