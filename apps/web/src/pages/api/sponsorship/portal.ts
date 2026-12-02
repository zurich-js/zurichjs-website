/**
 * Stripe's billing portal, for the card of a recurring sponsorship. No plan changes or cancelling
 * there (they go through this site and the agreement). A one-time payment has no card to change.
 *
 * POST /api/sponsorship/portal   (session cookie)   { cardOnly? } → 200 { ok, url } · 404 · 401 · 503 · 502
 *   `cardOnly` opens Stripe's page for a new card. When the subscription has a card of its own, that
 *   page would not change it, so the whole portal opens.
 * A missing portal configuration is a 503 about the card only; the rest of the page works.
 */
import { isRecurring } from '@zurichjs/sponsorship';
import type { APIRoute } from 'astro';
import { CONTACT_EMAIL, fail, json, methodNotAllowed, readJsonObject } from '../../../server/http.ts';
import { subscriptionHasOwnCard } from '../../../server/sponsor-invoices.ts';
import { signedInSponsor, type SponsorRouteDeps } from '../../../server/sponsor-route.ts';
import { createPortalSession } from '../../../server/sponsor-stripe.ts';
import { StripeUnavailable } from '../../../server/stripe.ts';

export const prerender = false;

export const handleSponsorPortal = (request: Request, deps: SponsorRouteDeps = {}) =>
  signedInSponsor(
    request,
    deps,
    async ({ sponsor, origin, lifecycle }) => {
      if (!sponsor?.stripeCustomerId || !isRecurring(sponsor.cycle)) return fail(404, 'This sponsorship has no card to change.');
      const wanted = (await readJsonObject(request))?.cardOnly === true;
      try {
        let cardOnly = wanted;
        if (wanted && sponsor.stripeSubscriptionId)
          try {
            cardOnly = !(await subscriptionHasOwnCard(sponsor.stripeSubscriptionId, lifecycle));
          } catch (cause) {
            if (cause instanceof StripeUnavailable) throw cause;
            // The whole portal can change either card.
            cardOnly = false;
            console.warn('[sponsorship] could not read the subscription card, so the whole portal opens');
          }
        return json(200, { ok: true, url: await createPortalSession(sponsor, origin, lifecycle.stripe, cardOnly) });
      } catch (cause) {
        if (!(cause instanceof StripeUnavailable)) throw cause;
        console.error('[sponsorship] billing portal not configured:', cause.message);
        return fail(503, `Your card can’t be changed right now. Write to ${CONTACT_EMAIL}.`);
      }
    },
    'open the card page',
  );

export const POST: APIRoute = ({ request }) => handleSponsorPortal(request);
export const ALL: APIRoute = () => methodNotAllowed('POST');
