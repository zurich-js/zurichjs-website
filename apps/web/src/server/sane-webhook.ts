/**
 * Sane's webhook (POST /api/sane/webhook): a rebuild when something the prerendered pages show changed there
 * (docs/systems/operations/rebuilds.md). It is signed the Standard Webhooks way, and queues a build as a
 * Sanity publish does.
 *
 * - `event.*` always queues one. The seat types arrive with every single ticket, so they queue one only when
 *   an event's tickets open, sell out or come back: when Sane's list differs from what this deploy was built
 *   with (/state-changes.json). Seats themselves are read live (server/tickets.ts) and need no build.
 * - A delivery that comes twice changes nothing: before the build it is already pending, and afterwards the
 *   deploy is newer than the change.
 *
 * Env: SANE_WEBHOOK_SECRET ("whsec_…"). Without it the address does not exist.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { PREVIEW_ORIGIN } from './deploy.ts';
import { json, methodNotAllowed } from './http.ts';
import { MAX_SIGNATURE_AGE_MS } from './rebuild.ts';
import { callSane, saneOrganization, type SaneDeps } from './sane.ts';

const SEATS = /^(ticket|order|refund|waiting_list)\./;
/** A build may still have read an answer Sane had cached, so only one that started later than this counts. */
const SETTLED_MS = 60_000;

export interface SaneWebhookDeps extends SaneDeps {
  queue: (reason: string) => Promise<void>;
  now?: number;
  /** A deploy preview: it takes a delivery and queues nothing, because a build would be production's. */
  preview?: boolean;
}

/** `webhook-signature` holds one or more `v1,<base64>`: HMAC-SHA256 of `<id>.<timestamp>.<body>`. */
export function validSaneSignature(headers: Headers, body: string, secret: string, now = Date.now()): boolean {
  const id = headers.get('webhook-id');
  const timestamp = headers.get('webhook-timestamp') ?? '';
  if (!id || !/^\d+$/.test(timestamp) || Math.abs(now - Number(timestamp) * 1000) > MAX_SIGNATURE_AGE_MS) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  if (!key.length) return false;
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest();
  return (headers.get('webhook-signature') ?? '').split(' ').some((s) => {
    const given = s.startsWith('v1,') ? Buffer.from(s.slice(3), 'base64') : undefined;
    return given?.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** What this deploy was built with (pages/state-changes.json.ts), or null when it cannot be read. */
async function builtWith(request: Request, deps: SaneWebhookDeps) {
  try {
    const res = await (deps.fetch ?? fetch)(new URL('/state-changes.json', request.url), { signal: AbortSignal.timeout(5_000) });
    return res.ok ? ((await res.json()) as { builtAt?: string; tickets?: Record<string, string> }) : null;
  } catch {
    return null;
  }
}

/** Whether an event's tickets are in another state than the pages say. Unknown counts as yes: a build too many is harmless. */
async function ticketsMoved(built: Record<string, string> | undefined, organization: string, deps: SaneWebhookDeps): Promise<boolean> {
  const now = await callSane<{ upcoming?: { slug: string; ticketState: string }[] }>({ path: ['public', 'organizations', organization], unkeyed: true }, deps);
  if (!built || !now.ok || !Array.isArray(now.data?.upcoming)) return true;
  return now.data.upcoming.some((e) => built[e.slug] !== e.ticketState);
}

export async function acceptSaneEvent(request: Request, deps: SaneWebhookDeps): Promise<Response> {
  const secret = (deps.env ?? process.env).SANE_WEBHOOK_SECRET;
  const organization = saneOrganization(deps);
  if (!secret || !organization) return json(404, { ok: false, error: 'Not found' });
  if (request.method !== 'POST') return methodNotAllowed('POST');
  const body = await request.text();
  if (!validSaneSignature(request.headers, body, secret, deps.now)) return json(401, { ok: false, error: 'Invalid signature' });

  if (deps.preview ?? !!PREVIEW_ORIGIN) return json(200, { ok: true, queued: false });

  let type = '';
  let at = Number.NaN;
  try {
    const event = JSON.parse(body) as { type?: unknown; occurredAt?: unknown };
    type = String(event.type ?? '');
    at = Date.parse(String(event.occurredAt));
  } catch {
    return json(400, { ok: false, error: 'Invalid JSON' });
  }
  const seats = SEATS.test(type);
  if (!seats && !type.startsWith('event.')) return json(200, { ok: true, queued: false });

  const built = await builtWith(request, deps);
  if (built?.builtAt && Date.parse(built.builtAt) > at + SETTLED_MS) return json(200, { ok: true, queued: false });
  if (seats && !(await ticketsMoved(built?.tickets, organization, deps))) return json(200, { ok: true, queued: false });
  await deps.queue(`Sane: ${type}`);
  return json(200, { ok: true, queued: true });
}
