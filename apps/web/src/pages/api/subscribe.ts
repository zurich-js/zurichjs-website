/**
 * The old newsletter signup. There is no mailing list (owner, 1st December 2026), so nothing is read,
 * saved or sent on. The address still answers, for an old page or script that posts to it.
 *
 * POST /api/subscribe
 *   410 { ok: false, error }  where conference news is
 */
import type { APIRoute } from 'astro';
import { CONTACT_EMAIL, fail, methodNotAllowed } from '../../server/http.ts';

export const prerender = false;

export const POST: APIRoute = () =>
  fail(410, `There is no mailing list any more, so your email wasn’t saved. Conference news is on conf.zurichjs.com, or write to ${CONTACT_EMAIL}.`);
export const ALL: APIRoute = () => methodNotAllowed('POST');
