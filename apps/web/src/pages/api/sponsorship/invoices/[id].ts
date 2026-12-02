/**
 * One of the sponsor's own invoices as a PDF. The id is looked up in their list, read again for
 * this request, so any other id is a 404. The file is streamed, never a redirect to Stripe. A
 * payment without an invoice answers the address of Stripe's receipt page.
 *
 * GET /api/sponsorship/invoices/:id   (session cookie)
 *   200 application/pdf (attachment), or { ok, receiptUrl }
 *   401 · 403 (not on a sponsorship) · 404 · 409 (no PDF yet) · 429 · 502 · 503
 */
import type { APIRoute } from 'astro';
import { CONTACT_EMAIL, fail, methodNotAllowed } from '../../../../server/http.ts';
import { rateLimited } from '../../../../server/rateLimit.ts';
import { feeStore } from '../../../../server/sponsor-fees.ts';
import { INVOICE_READS, openInvoice } from '../../../../server/sponsor-invoices.ts';
import { signedInSponsor, type SponsorRouteDeps } from '../../../../server/sponsor-route.ts';
import { StripeUnavailable } from '../../../../server/stripe.ts';

export const prerender = false;

export const handleSponsorInvoiceFile = (request: Request, id: string, routeDeps: SponsorRouteDeps = {}) =>
  signedInSponsor(
    request,
    routeDeps,
    async ({ user, sponsor, contact, store, env, deps, lifecycle }) => {
      if (!sponsor || !contact) return fail(403, 'Only the people on a sponsorship can see this. Ask a colleague, or write to us.');
      if (rateLimited('sponsorship-invoice-file', user.id, ...INVOICE_READS)) return fail(429, 'Too many downloads. Try again in a few minutes.');
      try {
        const file = await openInvoice(sponsor, id, { store, fees: deps.fees ?? feeStore(env), stripe: lifecycle.stripe });
        return file ?? fail(404, 'There is no such invoice on your sponsorship.');
      } catch (cause) {
        if (!(cause instanceof StripeUnavailable)) throw cause;
        console.error('[sponsorship] invoice file: Stripe not configured:', cause.message);
        return fail(503, `Your invoices are not available right now. Write to ${CONTACT_EMAIL}.`);
      }
    },
    'prepare your invoice',
  );

export const GET: APIRoute = ({ request, params }) => handleSponsorInvoiceFile(request, String(params.id ?? ''));
export const ALL: APIRoute = () => methodNotAllowed('GET');
