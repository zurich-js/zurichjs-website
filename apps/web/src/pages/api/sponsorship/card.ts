/**
 * How the sponsorship is paid, for "Your card details and invoices": brand, last four and expiry,
 * read from Stripe for this request. Never stored, never logged.
 *
 * GET /api/sponsorship/card   (session cookie)
 *   200 { ok, card: CardView } · 401 · 403 (not on a sponsorship) · 429 · 502 · 503
 */
import type { APIRoute } from 'astro';
import { CONTACT_EMAIL, fail, json, methodNotAllowed } from '../../../server/http.ts';
import { rateLimited } from '../../../server/rateLimit.ts';
import { feeStore } from '../../../server/sponsor-fees.ts';
import { INVOICE_READS, PRIVATE, sponsorCard } from '../../../server/sponsor-invoices.ts';
import { signedInSponsor, type SponsorRouteDeps } from '../../../server/sponsor-route.ts';
import { StripeUnavailable } from '../../../server/stripe.ts';

export const prerender = false;

export const handleSponsorCard = (request: Request, routeDeps: SponsorRouteDeps = {}) =>
  signedInSponsor(
    request,
    routeDeps,
    async ({ user, sponsor, contact, store, env, deps, lifecycle }) => {
      if (!sponsor || !contact) return fail(403, 'Only the people on a sponsorship can see this. Ask a colleague, or write to us.');
      if (rateLimited('sponsorship-card', user.id, ...INVOICE_READS)) return fail(429, 'Too many requests. Try again in a few minutes.');
      try {
        return json(200, { ok: true, card: await sponsorCard(sponsor, { store, fees: deps.fees ?? feeStore(env), stripe: lifecycle.stripe }) }, PRIVATE);
      } catch (cause) {
        if (!(cause instanceof StripeUnavailable)) throw cause;
        console.error('[sponsorship] card: Stripe not configured:', cause.message);
        return fail(503, `Your card details are not available right now. Write to ${CONTACT_EMAIL}.`);
      }
    },
    'load your card details',
  );

export const GET: APIRoute = ({ request }) => handleSponsorCard(request);
export const ALL: APIRoute = () => methodNotAllowed('GET');
