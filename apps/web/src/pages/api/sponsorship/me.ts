/**
 * The signed-in contact's sponsorship, for /partners/account.
 *
 * GET /api/sponsorship/me   (session cookie)
 *   200 {
 *     ok, email,
 *     contact (this person, never a colleague), sponsor | null, agreements (signer's name and role), logos, contracts, pendingChange,
 *     pendingChangeUnknown (Stripe could not be asked, or its schedule could not be read: pendingChange says nothing),
 *     agreementVersion, signedCurrent (an agreement on the current version exists: one tick is enough),
 *     signer: { name, title } | null (this person's last signature, to prefill),
 *     invitation: { company, tierName } | null (a colleague added this email; accept or decline),
 *     offer: { quote, payUrl, preparing } | null (pending: the board's open offer, with base, fee and total;
 *       payUrl only once its link is published, `preparing` while it is not)
 *     fees: { inForce, toConfirm } (recurring: the processing fee in force, and one the board offered to confirm)
 *     rafflesShown (the board set them up for raffle add-ons, or one they have is still on, paid for or owed)
 *   }
 *   401 · 503 · 502
 *
 * No Stripe ids, notes or audit log, and no other contact's name, email or role: those are for the board.
 */
import { AGREEMENT, type Sponsor } from '@zurichjs/sponsorship';
import type { APIRoute } from 'astro';
import { json, methodNotAllowed } from '../../../server/http.ts';
import { raffleStore, rafflesShown } from '../../../server/raffle.ts';
import { contactView, documentView, sponsorAgreementView, sponsorLogoView, sponsorView } from '../../../server/sponsor.ts';
import { offerCover } from '../../../server/sponsor-lifecycle.ts';
import { signedInSponsor, type SponsorRouteDeps } from '../../../server/sponsor-route.ts';
import { pendingChange } from '../../../server/sponsor-stripe.ts';
import { feeStore, quoteView } from '../../../server/sponsor-fees.ts';
import { tierInfo } from '@zurichjs/sponsorship';

export const prerender = false;

const changeOf = async (s: Sponsor, deps: SponsorRouteDeps, env: Record<string, string | undefined>) => {
  if (!s.stripeSubscriptionId || !(s.status === 'active' || s.status === 'past_due')) return { change: null, unknown: false };
  try {
    return { change: await pendingChange(s.stripeSubscriptionId, { env, fetch: deps.fetch, now: deps.now }), unknown: false };
  } catch (cause) {
    console.error(`[sponsorship] could not read the scheduled change of ${s.id}`, cause);
    return { change: null, unknown: true };
  }
};

export const handleSponsorMe = (request: Request, deps: SponsorRouteDeps = {}) =>
  signedInSponsor(
    request,
    deps,
    async ({ user, contact, sponsor: s, invitation, store, env, deps }) => {
      const base = { ok: true, email: user.email, agreementVersion: AGREEMENT.version };
      if (!s || !contact)
        return json(200, {
          ...base,
          contact: null,
          sponsor: null,
          invitation: invitation ? { company: invitation.sponsor.companyName, tierName: tierInfo(invitation.sponsor.tier).name } : null,
        });
      const [agreements, logos, documents, meetups, pending, cover] = await Promise.all([
        store.agreements(s.id),
        store.logos(s.id),
        store.documents(s.id),
        store.meetups(s.id),
        changeOf(s, deps, env),
        offerCover(s, store),
      ]);
      // Waiting for payment: the offer the board froze (fees.ts), so they see base, fee and total first.
      const fees = deps.fees ?? feeStore(env);
      const [quote, inForce, showRaffles] = await Promise.all([
        fees.openQuote(s.id, 'sponsorship', null),
        s.cycle === 'once' ? null : fees.acceptedQuote(s.id),
        rafflesShown(s, deps.raffles ?? raffleStore(env)),
      ]);
      const toConfirm = s.status !== 'pending' && quote?.interval ? quote : null;
      const mine = agreements.find((a) => a.signerEmail === user.email);
      return json(200, {
        ...base,
        contact: contactView(contact),
        // What covers the current offer decides how they sign: an ended or restarted one signs again in full.
        sponsor: sponsorView(s, meetups, cover.contracts.length > 0),
        agreements: agreements.map(sponsorAgreementView),
        logos: logos.slice(0, 5).map(sponsorLogoView),
        contracts: documents.map(documentView),
        pendingChange: pending.change,
        pendingChangeUnknown: pending.unknown,
        signedCurrent: cover.agreements.some((a) => a.version === AGREEMENT.version) || cover.contracts.length > 0,
        signer: mine ? { name: mine.signerName, title: mine.signerTitle } : null,
        invitation: null,
        offer:
          s.status === 'pending' && quote
            ? { quote: quoteView(quote), payUrl: quote.linkState === 'live' ? quote.linkUrl : null, preparing: !quote.interval && quote.linkState !== 'live' }
            : null,
        fees: { inForce: inForce ? quoteView(inForce) : null, toConfirm: toConfirm ? quoteView(toConfirm) : null },
        rafflesShown: showRaffles,
      });
    },
    'load your sponsorship',
  );

export const GET: APIRoute = ({ request }) => handleSponsorMe(request);
export const ALL: APIRoute = () => methodNotAllowed('GET');
