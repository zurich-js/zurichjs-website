/**
 * What a raffle offer would charge, before the board makes it.
 *   GET ?amountChf=&feeChoice=absorb|pass_through → 200 { ok, preview: PaymentLinkPreview } · 400 · 409 (fee gate closed)
 */
import type { APIRoute } from 'astro';
import { fail, json, methodNotAllowed } from '../../../../../server/http.ts';
import { parseAmount, previewRaffle } from '../../../../../server/raffle-offer.ts';
import { sponsorAdminRoute, type SponsorAdminDeps } from '../../../../../server/sponsor-admin.ts';
import { feeStore } from '../../../../../server/sponsor-fees.ts';
import { previewView } from '../sponsors/[id]/payment-link.ts';

export const prerender = false;

export const handleRafflePreview = (request: Request, deps: SponsorAdminDeps = {}) =>
  sponsorAdminRoute(
    request,
    deps,
    async ({ env, policy }) => {
      const q = new URL(request.url).searchParams;
      const amount = parseAmount(q.get('amountChf'), q.get('feeChoice'));
      if (!amount.ok) return fail(400, amount.error, { field: amount.field });
      const { figures, estimate } = await previewRaffle(amount.value.amountMinor, amount.value.feeChoice, deps.fees ?? feeStore(env), policy);
      return json(200, { ok: true, preview: previewView(figures, 'Raffle add-on', estimate) });
    },
    'work out the amounts',
  );

export const GET: APIRoute = ({ request }) => handleRafflePreview(request);
export const ALL: APIRoute = () => methodNotAllowed('GET');
