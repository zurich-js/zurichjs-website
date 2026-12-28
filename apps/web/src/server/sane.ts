/**
 * The one way this site's server talks to Sane at run time (docs/domains/events/api.md). Every call answers a
 * result, never throws, and never logs a path that holds a token.
 *
 * With `SANE_API_KEY` set, a call for a visitor also says who is behind it: the visitor's address, so
 * Sane counts its limits per visitor and not for this server, and the email of a verified session.
 * Both come from the server (Netlify's address header, the session), never from the request's body.
 * Without a key the same calls work, and Sane counts them all under this server's address.
 */
import { isIP } from 'node:net';
import type { SaneSettings } from '@zurichjs/content/sane-settings';
import { SANE } from '../lib/sane.ts';
import type { Env } from './http.ts';

const TIMEOUT_MS = 12_000;

export interface SaneDeps {
  env?: Env;
  settings?: SaneSettings;
  fetch?: typeof fetch;
}

/** Who the call is for. */
export interface Visitor {
  address?: string;
  verifiedEmail?: string;
}

export interface SaneRefusal {
  ok: false;
  /** 0 when Sane did not answer. */
  status: number;
  code: string;
  /** Sane's own sentence, when it gave one. */
  detail?: string;
  retryAfter?: string;
  body?: Record<string, unknown>;
}
export type SaneAnswer<T> = { ok: true; status: number; data: T } | SaneRefusal;

export interface SaneCall {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH';
  /** Path segments: each is encoded, so a value can never change the route. */
  path: (string | number)[];
  query?: Record<string, string>;
  body?: unknown;
  idempotencyKey?: string;
  visitor?: Visitor;
  /** Leave the key out, for a public answer everyone shares. */
  unkeyed?: boolean;
  /** For an image or a calendar file. */
  as?: 'json' | 'text';
}

/** The site's own organisation on Sane, or undefined: then nothing here is offered. */
export const saneOrganization = (deps: SaneDeps = {}) => (deps.settings ?? SANE).organization;

/** The visitor's address as Netlify saw it, or undefined. A header the visitor can write is never read. */
export function visitorAddress(request: Request): string | undefined {
  const ip = request.headers.get('x-nf-client-connection-ip')?.trim();
  return ip && isIP(ip) ? ip : undefined;
}

export async function callSane<T>(call: SaneCall, deps: SaneDeps = {}): Promise<SaneAnswer<T>> {
  const { apiUrl } = deps.settings ?? SANE;
  const key = call.unkeyed ? undefined : (deps.env ?? process.env).SANE_API_KEY;
  const url = new URL(`${apiUrl}/v1/${call.path.map((p) => encodeURIComponent(p)).join('/')}`);
  for (const [k, v] of Object.entries(call.query ?? {})) url.searchParams.set(k, v);
  const headers: Record<string, string> = { accept: call.as === 'text' ? '*/*' : 'application/json' };
  if (call.body !== undefined) headers['content-type'] = 'application/json';
  if (call.idempotencyKey) headers['idempotency-key'] = call.idempotencyKey;
  if (key) {
    headers.authorization = `Bearer ${key}`;
    if (call.visitor?.address) headers['sane-visitor-address'] = call.visitor.address;
    if (call.visitor?.verifiedEmail) headers['sane-verified-email'] = call.visitor.verifiedEmail;
  }
  try {
    const res = await (deps.fetch ?? fetch)(url, {
      method: call.method ?? 'GET',
      headers,
      body: call.body === undefined ? undefined : JSON.stringify(call.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      if (call.as === 'text') return { ok: true, status: res.status, data: (await res.text()) as T };
      const raw = await res.text();
      return { ok: true, status: res.status, data: (raw ? JSON.parse(raw) : null) as T };
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const code = typeof body?.code === 'string' ? body.code : `http_${res.status}`;
    // A key that no longer works is ours to fix, and no visitor can say so.
    if (res.status === 401) console.error(`[sane] SANE_API_KEY was refused (${code})`);
    return {
      ok: false,
      status: res.status,
      code,
      detail: typeof body?.detail === 'string' ? body.detail : undefined,
      retryAfter: res.headers.get('retry-after') ?? undefined,
      body: body ?? undefined,
    };
  } catch (cause) {
    console.error(`[sane] no answer (${call.method ?? 'GET'} ${call.path.slice(0, 2).join('/')}): ${(cause as Error).name}`);
    return { ok: false, status: 0, code: 'unreachable' };
  }
}
