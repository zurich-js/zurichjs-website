/**
 * Ask the board to add a person to the sponsorship. The board adds or declines them in the admin
 * area. The answer is the same for someone new, someone already asked for and someone who has
 * access already, and each posts one Slack note, so neither the answer nor its timing says who has
 * access. At most 5 requests an hour per person and 10 per sponsorship.
 *
 * POST /api/sponsorship/contact-requests   (session cookie)   { name, email, note? }
 *   200 { ok } · 400 { error, field } · 401 · 403 · 404 · 409 (ended) · 429
 */
import type { APIRoute } from 'astro';
import { fail, json, methodNotAllowed, readJsonObject } from '../../../server/http.ts';
import { rateLimited } from '../../../server/rateLimit.ts';
import { adminUrl, note, who } from '../../../server/sponsor.ts';
import { parseContactRequest } from '../../../server/sponsor-input.ts';
import { signedInSponsor, type SponsorRouteDeps } from '../../../server/sponsor-route.ts';

export const prerender = false;

const HOUR = 60 * 60_000;

export const handleContactRequest = (request: Request, deps: SponsorRouteDeps = {}) =>
  signedInSponsor(
    request,
    deps,
    async ({ user, sponsor, contact, store, origin, lifecycle }) => {
      if (!sponsor || !contact) return fail(404, 'There is no sponsorship on this account yet.');
      if (sponsor.status === 'ended') return fail(409, 'This sponsorship has ended.');
      if (rateLimited('sponsorship-contact-request', user.id, 5, HOUR) || rateLimited('sponsorship-contact-request', sponsor.id, 10, HOUR))
        return fail(429, 'Too many requests. Try again in an hour.');
      const parsed = parseContactRequest((await readJsonObject(request)) ?? {});
      if (!parsed.ok) return fail(400, parsed.error, { field: parsed.field });
      const created = await store.requestContact(sponsor.id, { ...parsed.value, requestedBy: contact.id }, { kind: 'sponsor', id: user.id });
      // The company only: the person's name and email stay in the admin area.
      await note(
        `:bust_in_silhouette: ${who(sponsor)} asked us to add a person${created ? '' : ' again (the first request is still open)'}. Add or decline them: ${adminUrl(origin, sponsor.id)}`,
        lifecycle,
      );
      return json(200, { ok: true });
    },
    'send the request',
  );

export const POST: APIRoute = ({ request }) => handleContactRequest(request);
export const ALL: APIRoute = () => methodNotAllowed('POST');
