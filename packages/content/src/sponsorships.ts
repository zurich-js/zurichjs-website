/**
 * Paid sponsorships decide who is a current sponsor (owner, 19th and 30th November 2026).
 *
 * The partner list (the `partners` table; the list in partners.ts for a build without the database)
 * owns each partner's logos, hover colour, link and words. The sponsorships database (docs/domains/sponsorship/overview.md) owns who
 * is a current sponsor and at which tier:
 *
 *   a running sponsorship linked to a partner   -> that partner is a current sponsor at the database's tier
 *   a running sponsorship without a partner     -> listed by company name, without a logo
 *   a sponsor without a running one             -> a past sponsor, without a tier, whatever its record says;
 *                                                  its other roles stay as they are (`pastSponsor`)
 *   anyone else                                 -> as the partner record says, without a tier
 *
 * The last two hold only with `decide`: the partners are records of the database (at least one) and the
 * sponsorships were read (index.ts). Otherwise a partner with an ended sponsorship, and no other kind, is
 * a past sponsor without a tier, and the partner list stands as it is for everyone without a sponsorship.
 *
 * A one-time sponsorship (a sponsor of one or more meetups) is current for its paid term like any
 * other, but it is thanked on the meetups it sponsors, not as a season sponsor of every meetup: the
 * partner gets `coverage` (those meetups' ids) and those events list it as a sponsor. How long a
 * one-time sponsor stays listed beyond that is an open owner question; it is not invented here.
 *
 * A sponsor is linked by its `partnerId` (the admin area's "Partner record"), which equals the partner's
 * `id`. Names are never used to link. This file is pure: the database is read by the caller
 * (apps/web/src/server/sponsor-public.ts) and handed in, so the content package stays dependency-free.
 */
import type { Event, Partner, SponsorTier } from '@zurichjs/events';
import { isDelisted } from './partners.ts';

/** What the public site needs from a row of the `sponsors` table. */
export interface SponsorshipRow {
  id: string;
  companyName: string;
  website: string | null;
  tier: string;
  status: string;
  partnerId: string | null;
  /** `once` for a one-time sponsorship. */
  cycle?: string;
  /** A one-time sponsorship's meetups (event ids). */
  eventIds?: string[];
}

/** Reads the sponsorships for a build; null when no database is configured. */
export type SponsorshipSource = (env: Record<string, string | undefined>) => Promise<SponsorshipRow[] | null>;

/** Reads the partner records for a build; null when no database is configured, empty when none are there yet. */
export type PartnerSource = (env: Record<string, string | undefined>) => Promise<Partner[] | null>;

/** The database readers a build hands to `loadContent`. */
export interface ContentDatabase {
  partners?: PartnerSource;
  sponsorships?: SponsorshipSource;
  /** Read the database again after this long (the dev server); without it, once per build. */
  refreshMs?: number;
}

/** Highest first. */
const TIERS: SponsorTier[] = ['champion', 'builder', 'friend', 'supporter'];
/** `isRunning` in @zurichjs/sponsorship: the sponsor gets the tier's benefits. */
const RUNNING = ['active', 'past_due', 'ending'];

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
const tierOf = (r: SponsorshipRow) => (TIERS as string[]).indexOf(r.tier);
const highest = (rows: SponsorshipRow[]) => [...rows].sort((a, b) => tierOf(a) - tierOf(b))[0]!;
/** Running only through one-time sponsorships: the meetups they cover; otherwise undefined (a season sponsor). */
const coverageOf = (running: SponsorshipRow[]) => (running.every((r) => r.cycle === 'once') ? [...new Set(running.flatMap((r) => r.eventIds ?? []))] : undefined);
const webUrl = (s: string | null) => {
  try {
    const u = new URL(s ?? '');
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : undefined;
  } catch {
    return undefined;
  }
};

/** A partner without a running sponsorship, where only those make a current sponsor. */
function withoutRunning(p: Partner, ended: boolean): Partner {
  const { tier: _tier, ...rest } = p;
  if (!ended && !p.kinds.includes('sponsor')) return rest;
  if (p.kinds.every((k) => k === 'sponsor')) return { ...rest, kinds: ['sponsor'], current: false };
  return { ...rest, kinds: p.kinds.includes('sponsor') ? p.kinds : ['sponsor', ...p.kinds], pastSponsor: true };
}

/**
 * The partner list with the sponsorships applied. `notes` says what a person should look at
 * (a sponsor shown without a logo, a sponsor left out); the build logs them. `decide`: see above.
 */
export function applySponsorships(
  partners: Partner[],
  rows: SponsorshipRow[],
  events: Event[] = [],
  { decide = false }: { decide?: boolean } = {},
): { partners: Partner[]; events: Event[]; notes: string[] } {
  const notes: string[] = [];
  const valid = rows.filter((r) => tierOf(r) >= 0);
  const key = (r: SponsorshipRow) => r.partnerId?.trim() || null;
  const linked = (id: string) => valid.filter((r) => key(r) === id);
  const ids = new Set(partners.map((p) => p.id));

  const out = partners.map((p): Partner => {
    const mine = linked(p.id);
    // Withdrawn from promotion by the owner: a sponsorship never brings them back.
    if (isDelisted(p) || (mine.length === 0 && !decide)) return p;
    const running = mine.filter((r) => RUNNING.includes(r.status));
    if (running.length > 0) {
      const coverage = coverageOf(running);
      return {
        ...p,
        kinds: p.kinds.includes('sponsor') ? p.kinds : ['sponsor', ...p.kinds],
        tier: highest(running).tier as SponsorTier,
        current: true,
        ...(coverage ? { coverage } : {}),
      };
    }
    const ended = mine.some((r) => r.status === 'ended');
    if (decide) return withoutRunning(p, ended);
    if (!ended) return p;
    // Ended: no tier any more. A partner who is also a host or another kind keeps its own current flag.
    const { tier: _tier, ...rest } = p;
    return p.kinds.every((k) => k === 'sponsor') ? { ...rest, kinds: ['sponsor'], current: false } : rest;
  });

  // Running sponsorships without a partner record: the company name, no logo.
  const names = new Set(partners.flatMap((p) => [norm(p.id), norm(p.name)]));
  const unlinked = new Map<string, SponsorshipRow[]>();
  for (const r of valid) {
    const k = key(r);
    if (!RUNNING.includes(r.status) || (k && ids.has(k))) continue;
    const id = k ?? `sponsor-${r.id}`;
    unlinked.set(id, [...(unlinked.get(id) ?? []), r]);
  }
  for (const [id, group] of unlinked) {
    const r = highest(group);
    if (isDelisted({ id, name: r.companyName })) {
      notes.push(`"${r.companyName}" has a running sponsorship but is withdrawn from promotion: not shown.`);
    } else if (names.has(norm(r.companyName))) {
      // The same company as a partner record, but not linked: never a second, logo-less entry.
      notes.push(
        `"${r.companyName}" has a running sponsorship that is not linked to its partner record: choose its partner record in /admin/sponsors. ${
          decide ? 'It is not shown as a current sponsor until then.' : 'The partner list is shown unchanged.'
        }`,
      );
    } else {
      const coverage = coverageOf(group);
      out.push({ id, name: r.companyName, url: webUrl(r.website), kinds: ['sponsor'], tier: r.tier as SponsorTier, current: true, ...(coverage ? { coverage } : {}) });
      notes.push(`"${r.companyName}" has a running sponsorship and no partner record: shown by name, without a logo.`);
    }
  }
  // The meetups a one-time sponsor covers thank it as a sponsor.
  const sponsorsOf = new Map<string, string[]>();
  for (const p of out) for (const e of p.coverage ?? []) sponsorsOf.set(e, [...(sponsorsOf.get(e) ?? []), p.id]);
  const withCoverage = events.map((e) => {
    const ids = (sponsorsOf.get(e.id) ?? []).filter((id) => !(e.supporters ?? []).some((s) => s.partnerId === id));
    return ids.length ? { ...e, supporters: [...(e.supporters ?? []), ...ids.map((partnerId) => ({ partnerId, role: 'sponsor' as const }))] } : e;
  });
  return { partners: out, events: withCoverage, notes };
}
