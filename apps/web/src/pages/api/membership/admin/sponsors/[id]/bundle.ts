/**
 * The meetups (and price per meetup) of a one-time sponsorship: a bundle at a custom price before
 * it is paid, or moving its meetups afterwards (e.g. a meetup was cancelled).
 *   POST { eventIds: string[], feePayer?: 'absorb' (default), pricePerMeetup?: number | null (CHF; null = list price) }
 *     or { eventIds: string[], feePayer: 'sponsor', netPerMeetup: number | null (CHF ZurichJS receives; null = list price),
 *          pricePerMeetup: the price per meetup the board saw }: the price covers Stripe's fee
 *     → 200 { ok, sponsor } · 400 · 404 · 409 (also: the price is not the one the board saw, the price
 *     cannot cover the fee, or an open offer adds it)
 *   With eventIds only, the price stays; a price that covers the fee must come out the same for the meetups.
 */
import type { APIRoute } from 'astro';
import { fail, json, methodNotAllowed, readJsonObject } from '../../../../../../server/http.ts';
import { adminSponsorView } from '../../../../../../server/sponsor.ts';
import { BOARD, resolveMeetups, sponsorAdminRoute, type SponsorAdminDeps } from '../../../../../../server/sponsor-admin.ts';
import { setBundle } from '../../../../../../server/sponsor-lifecycle.ts';
import { agreedPrice, parseAgreedAmount } from '../../../../../../server/sponsor-price.ts';
import { upcomingMeetups } from '../../../../../../server/sponsor-meetups.ts';

export const prerender = false;

export const handleBundle = (request: Request, id: string, deps: SponsorAdminDeps = {}) =>
  sponsorAdminRoute(
    request,
    deps,
    async ({ store, env, lifecycle }) => {
      const s = await store.get(id);
      if (!s) return fail(404, 'No such sponsor.');
      const body = (await readJsonObject(request)) ?? {};
      const ids = Array.isArray(body.eventIds) ? [...new Set(body.eventIds.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 200))] : [];
      if (!ids.length) return fail(400, 'Choose at least one meetup.', { field: 'eventIds' });
      const stays = !['feePayer', 'pricePerMeetup', 'netPerMeetup'].some((k) => k in body);
      // A form from before the fee in the price sends the price alone: saving it would drop the split, and the fee could be added again.
      if (s.status === 'pending' && s.netPerMeetup !== null && 'pricePerMeetup' in body && !('feePayer' in body))
        return fail(409, 'The price covers Stripe’s fee, and this page is out of date. Reload it and try again.', { field: 'pricePerMeetup' });
      const amount = parseAgreedAmount(
        !stays ? body : s.netPerMeetup === null ? { pricePerMeetup: s.pricePerMeetup } : { feePayer: 'sponsor', netPerMeetup: s.netPerMeetup, pricePerMeetup: s.pricePerMeetup },
      );
      if (!amount.ok) return fail(400, amount.error, { field: amount.field });
      const meetups = await resolveMeetups(ids, deps.meetups ?? (() => upcomingMeetups(env, lifecycle.fetch)));
      const price = stays && s.status !== 'pending' ? s : await agreedPrice(s, meetups.length, amount.value, lifecycle);
      const updated = await setBundle(s, meetups, price, BOARD, lifecycle);
      return json(200, { ok: true, sponsor: adminSponsorView(updated, await store.meetups(s.id), (await store.documents(s.id)).length > 0) });
    },
    'save the meetups',
  );

export const POST: APIRoute = ({ request, params }) => handleBundle(request, String(params.id ?? ''));
export const ALL: APIRoute = () => methodNotAllowed('POST');
