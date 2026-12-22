/**
 * Raffle add-ons for the board.
 *   GET ?sponsorId= → { ok, raffles: AdminRaffleView[], terms: { open, version?, reason? }, rules: { open, version?, reason? }, fees: gate,
 *     add: { draft, offer } (with sponsorId: why each is refused now, or null) }
 *   POST { requestId, sponsorId, action: 'draft' | 'offer', eventId, prize, quantity, fulfilment: 'zurichjs' | 'in_kind',
 *          amountChf?, feeChoice?, expectTotalMinor? }
 *     Adds a raffle for the sponsor and turns their raffle switch on, in one commit. `draft` keeps it
 *     from the sponsor. `offer` also makes the offer, under the rules of an offer for a proposal
 *     ([id]/index.ts): the raffle terms, an eligible sponsorship, an upcoming published meetup, and the
 *     total the board saw (expectTotalMinor, for a prize ZurichJS buys).
 *     The same requestId again returns the raffle it added.
 *     An offer emails the sponsor's contacts (`email`: whether it went out and to how many; null for a draft).
 *     → 200 { ok, raffle, email } · 400 · 404 · 409
 */
import { RaffleRuleError, sameDraft, type Raffle } from '@zurichjs/raffle';
import { quoteFigures } from '@zurichjs/sponsorship';
import type { APIRoute } from 'astro';
import { fail, json, methodNotAllowed, readJsonObject } from '../../../../../server/http.ts';
import { loadAdminView, parsePrize, raffleStore, rulesGate, termsGate } from '../../../../../server/raffle.ts';
import { addBlocks, checkTotal, deliverOffer, offerRaffle, parseAmount } from '../../../../../server/raffle-offer.ts';
import { raffleTransaction } from '../../../../../server/raffle-transaction.ts';
import { BOARD, sponsorAdminRoute, type SponsorAdminDeps } from '../../../../../server/sponsor-admin.ts';
import { currentGate, feeStore, gateView } from '../../../../../server/sponsor-fees.ts';
import { upcomingMeetups } from '../../../../../server/sponsor-meetups.ts';

export const prerender = false;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const handleAdminRaffles = (request: Request, deps: SponsorAdminDeps = {}) =>
  sponsorAdminRoute(
    request,
    deps,
    async ({ env, origin, policy, store }) => {
      const raffles = deps.raffles ?? raffleStore(env);
      const fees = deps.fees ?? feeStore(env);
      const sponsorId = new URL(request.url).searchParams.get('sponsorId');
      const list = sponsorId ? await raffles.bySponsor(sponsorId, { drafts: true }) : await raffles.list();
      const views = await Promise.all(list.map((r) => loadAdminView(r, raffles, fees, origin, policy)));
      const sponsor = sponsorId ? await store.get(sponsorId) : null;
      const gate = termsGate(policy);
      const rules = rulesGate(policy);
      return json(200, {
        ok: true,
        raffles: views,
        unmatchedPayments: sponsorId ? undefined : await raffles.unmatchedPayments(),
        terms: gate.open ? { open: true, version: gate.version } : gate,
        rules: rules.open ? { open: true, version: rules.version } : rules,
        fees: gateView(await currentGate(fees, policy)),
        add: sponsor ? addBlocks(sponsor, policy, new Date(deps.now ?? Date.now())) : undefined,
      });
    },
    'load the raffles',
  );

export const handleAddRaffle = (request: Request, deps: SponsorAdminDeps = {}) =>
  sponsorAdminRoute(
    request,
    deps,
    async ({ env, origin, policy, store, lifecycle }) => {
      const raffles = deps.raffles ?? raffleStore(env);
      const fees = deps.fees ?? feeStore(env);
      const now = new Date(deps.now ?? Date.now());
      const body = (await readJsonObject(request)) ?? {};
      if (typeof body.requestId !== 'string' || !UUID.test(body.requestId)) return fail(400, 'Reload the page and try again.', { field: 'requestId' });
      const requestId = body.requestId.toLowerCase();
      if (body.action !== 'draft' && body.action !== 'offer') return fail(400, 'Say whether to save a draft or offer it.', { field: 'action' });
      const offer = body.action === 'offer';
      const prize = parsePrize(body);
      if (!prize.ok) return fail(400, prize.error, { field: prize.field });
      const eventId = typeof body.eventId === 'string' ? body.eventId : '';
      const amount = prize.value.fulfilment === 'zurichjs' ? parseAmount(body.amountChf, body.feeChoice) : null;
      if (amount && !amount.ok) return fail(400, amount.error, { field: amount.field });
      const s = typeof body.sponsorId === 'string' ? await store.get(body.sponsorId) : null;
      if (!s) return fail(404, 'No such sponsor.');

      const content = { ...prize.value, sponsorId: s.id, eventId, budgetMinor: amount?.value.amountMinor ?? 0, feeChoice: amount?.value.feeChoice ?? null, requestId };
      const answer = async (r: Raffle) => {
        const email = await deliverOffer(r, raffles, lifecycle);
        return json(200, { ok: true, raffle: await loadAdminView(r, raffles, fees, origin, policy), email });
      };
      const before = await raffles.byRequest(requestId);
      if (before && (!offer || before.stage !== 'draft')) return answer(sameDraft(before, content));

      const gate = termsGate(policy);
      const figures = amount ? quoteFigures(amount.value.amountMinor, amount.value.feeChoice, await currentGate(fees, policy)) : null;
      if (offer && figures) checkTotal(figures, body.expectTotalMinor);
      const meetup = (await (deps.meetups ?? (() => upcomingMeetups(env, lifecycle.fetch)))()).find((m) => m.id === eventId);
      if (!meetup) return fail(400, 'Choose an upcoming meetup.', { field: 'eventId' });

      const r = await raffleTransaction(env, requestId, deps, async (stores) => {
        const why = addBlocks((await stores.store.get(s.id))!, policy, now)[offer ? 'offer' : 'draft'];
        if (why) throw new RaffleRuleError(why, 'not_eligible');
        const draft = await stores.raffles.createDraft({ ...content, eventTitle: meetup.title, eventDate: meetup.date }, BOARD);
        // Read again: a second click waited here for the first one's commit.
        if (!(await stores.store.get(s.id))!.rafflesEnabled) await stores.store.update(s.id, { rafflesEnabled: true }, BOARD);
        return offer && gate.open && draft.stage === 'draft' ? offerRaffle(draft, figures, gate, origin, stores) : draft;
      });
      return answer(r);
    },
    'add the raffle',
  );

export const GET: APIRoute = ({ request }) => handleAdminRaffles(request);
export const POST: APIRoute = ({ request }) => handleAddRaffle(request);
export const ALL: APIRoute = () => methodNotAllowed('GET, POST');
