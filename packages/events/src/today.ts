/**
 * The Tonight page (/today). It must never call a future meetup "tonight".
 *
 *   upcoming  before the event's day (Zurich calendar)      "Next meetup: Thursday 12 November"
 *   today     the event's day, before doors                  arrival, venue, programme
 *   live      from doors until the evening ends              now / next, rate the talks
 *   after     after the evening, until doors + 48 h          thanks, feedback
 *   none      nothing dated is coming up                     what to do meanwhile
 */
import { zurichDay } from './format.ts';
import { FEEDBACK_WINDOW_MS } from './state.ts';
import type { Event, Partner, SponsorTier, SupporterRole } from './types.ts';

export type TodayPhase = 'upcoming' | 'today' | 'live' | 'after' | 'none';

const EVENING_MS = 4 * 3600_000;
const dated = (e: Event) => !!e.startsAt && !['cancelled', 'postponed', 'tbc'].includes(e.status);

/** The meetup the page is about: one whose feedback window is open, else the next dated one. */
export function pickTodayEvent(events: Event[], now: Date): Event | undefined {
  const t = now.getTime();
  const list = events.filter(dated).sort((a, b) => Date.parse(a.startsAt!) - Date.parse(b.startsAt!));
  const recent = list.filter((e) => Date.parse(e.startsAt!) <= t && t < Date.parse(e.startsAt!) + FEEDBACK_WINDOW_MS).pop();
  return recent ?? list.find((e) => Date.parse(e.startsAt!) > t);
}

export function todayPhase(ev: Event | undefined, now: Date): TodayPhase {
  if (!ev?.startsAt || !dated(ev)) return 'none';
  const t = now.getTime();
  const start = Date.parse(ev.startsAt);
  const end = ev.endsAt ? Date.parse(ev.endsAt) : start + EVENING_MS;
  if (t >= start + FEEDBACK_WINDOW_MS) return 'none';
  if (t >= end) return 'after';
  if (t >= start) return 'live';
  return zurichDay(now) === zurichDay(ev.startsAt) ? 'today' : 'upcoming';
}

const ROLE_ORDER: SupporterRole[] = ['venue', 'food', 'sponsor', 'community'];
export const ROLE_LABEL: Record<SupporterRole, string> = { venue: 'Venue host', food: 'Food and drinks', sponsor: 'Sponsor', community: 'Community partner' };

/** Who supports this event: its hosts (venue) and its listed supporters, once each, venue first. */
export function eventSupporters(ev: Pick<Event, 'hosts' | 'supporters'>, partners: Partner[]): { partner: Partner; role: SupporterRole }[] {
  const byId = new Map(partners.map((p) => [p.id, p]));
  const out = new Map<string, { partner: Partner; role: SupporterRole }>();
  for (const s of ev.supporters ?? []) {
    const partner = byId.get(s.partnerId);
    if (partner && !out.has(partner.id)) out.set(partner.id, { partner, role: s.role });
  }
  for (const id of ev.hosts ?? []) {
    const partner = byId.get(id);
    if (partner && !out.has(id)) out.set(id, { partner, role: 'venue' });
  }
  return [...out.values()].sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));
}

/**
 * Who an event page (or Tonight) thanks.
 *   own     the event's own hosts and supporters. On a past event this is history,
 *           so a partner withdrawn from promotion may still be named; on an
 *           upcoming one it is left out.
 *   season  current sponsors, only while the event is not past: a past event never
 *           implies that today's sponsors supported it. A one-time sponsor (`coverage`) is
 *           thanked on the meetups it sponsors, not as a season sponsor on the others.
 */
export function eventThanks(ev: Pick<Event, 'hosts' | 'supporters'>, partners: Partner[], { past }: { past: boolean }) {
  const own = eventSupporters(ev, partners).filter((s) => past || !s.partner.delisted);
  const season = past ? [] : groupPartners(partners).currentSponsors.filter((p) => !p.coverage && !own.some((x) => x.partner.id === p.id));
  return { own, season };
}

const TIERS: SponsorTier[] = ['champion', 'builder', 'friend', 'supporter'];
const TIER_ORDER = [...TIERS, undefined];
export const TIER_LABEL: Record<SponsorTier, string> = {
  champion: 'Community Champions',
  builder: 'Community Builders',
  friend: 'Community Friends',
  supporter: 'Community Supporters',
};

/**
 * Partners grouped for display (/partners, the home page). Only partners marked current are ever called
 * current sponsors or partners; venues are "have hosted us", so they need no flag.
 * A current sponsor appears only with the sponsors, never again in a category. A past sponsor keeps its
 * other roles, so it can be in `pastSponsors` and in one of them (`pastSponsor`); a page lists it once
 * (`homePartners`, `previousPartners`).
 */
export function groupPartners(partners: Partner[]) {
  const byTier = (a: Partner, b: Partner) => TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier) || a.name.localeCompare(b.name);
  const byName = (a: Partner, b: Partner) => a.name.localeCompare(b.name);
  // Partners withdrawn from promotion never appear in any list, current or previous. Neither does a
  // record without a kind: a sponsor invited but not paying yet.
  partners = partners.filter((p) => !p.delisted && p.kinds.length > 0);
  const has = (p: Partner, k: Partner['kinds'][number]) => p.kinds.includes(k);
  const sponsor = (p: Partner) => has(p, 'sponsor');
  const host = (p: Partner) => has(p, 'venue') || has(p, 'food');
  const sponsorNow = (p: Partner) => sponsor(p) && p.current && !p.pastSponsor;
  const currentSponsors = partners.filter(sponsorNow).sort(byTier);
  // A past sponsor is in one category: with the hosts, when it is one.
  const current = (k: Partner['kinds'][number]) => partners.filter((p) => p.current && (p.pastSponsor ? !host(p) : !sponsor(p)) && has(p, k)).sort(byName);
  return {
    currentSponsors,
    /** Current sponsors by tier, highest first; sponsors without a tier last. Empty tiers are left out. */
    sponsorsByTier: [...TIERS, undefined].map((tier) => ({ tier, partners: currentSponsors.filter((p) => p.tier === tier) })).filter((g) => g.partners.length > 0),
    pastSponsors: partners.filter((p) => sponsor(p) && !sponsorNow(p)).sort(byTier),
    // A current sponsor that also hosted is listed with the sponsors only.
    venues: partners.filter((p) => host(p) && !sponsorNow(p)).sort(byName),
    conferences: current('conference'),
    communities: current('community').filter((p) => !has(p, 'conference')),
    supporting: current('supporting').filter((p) => !has(p, 'conference') && !has(p, 'community')),
    pastPartners: partners.filter((p) => !p.current && !sponsor(p) && !host(p)).sort(byName),
  };
}

/** The three rows of the home page. A past sponsor or host that is current in another role is not a past supporter. */
export function homePartners(partners: Partner[]) {
  const g = groupPartners(partners);
  const past = [...g.pastSponsors, ...g.venues, ...g.pastPartners].filter((p) => !p.current);
  return {
    sponsors: [...g.currentSponsors, ...g.venues.filter((p) => p.current)],
    partners: [...g.conferences, ...g.communities, ...g.supporting],
    // Once each: a past sponsor that also hosted is one supporter.
    past: [...new Map(past.map((p) => [p.id, p])).values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** "Previous partners and sponsors" on /partners: those no group above it lists. */
export function previousPartners(partners: Partner[]) {
  const g = groupPartners(partners);
  const listed = new Set([...g.venues, ...g.conferences, ...g.communities, ...g.supporting]);
  return [...g.pastSponsors, ...g.pastPartners].filter((p) => !listed.has(p));
}

/** "Since 2025", "2024–2025", or undefined when no dates are recorded. */
export const partnerPeriod = (p: Pick<Partner, 'since' | 'until'>) => {
  const y = (d?: string) => d?.slice(0, 4);
  if (p.since && p.until) return y(p.since) === y(p.until) ? `In ${y(p.since)}` : `${y(p.since)}–${y(p.until)}`;
  if (p.since) return `Since ${y(p.since)}`;
  if (p.until) return `Until ${y(p.until)}`;
  return undefined;
};
