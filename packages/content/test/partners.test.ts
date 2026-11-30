import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { eventSupporters, eventThanks, groupPartners, type Event, type Partner } from '@zurichjs/events';
import { PARTNERS, PARTNER_RECORDS, REACH_STATS, SPONSORSHIP_TIERS, applySponsorships, isDelisted, venueHost, withEventPartners, withPartnerFallback } from '../src/index.ts';

const ev = (slug: string, venue?: string, extra: Partial<Event> = {}): Event => ({
  id: slug,
  slug,
  title: slug,
  status: 'scheduled',
  description: '',
  agenda: [],
  practical: [],
  photos: [],
  venue: venue ? { name: venue } : undefined,
  hosts: [],
  supporters: [],
  ...extra,
});

describe('production partner record', () => {
  it('every entry has a source and a logo that exists', () => {
    const pub = fileURLToPath(new URL('../../../apps/web/public', import.meta.url));
    for (const p of PARTNER_RECORDS) {
      // Documented sources only: the old site, or the sponsor banners on the owner's event photos.
      expect(p.source, p.id).toMatch(/^(old-|photo-banners$|prospectus$|owner$)/);
      expect(p.logo && existsSync(`${pub}${p.logo}`), `${p.id} logo ${p.logo}`).toBe(true);
    }
  });
  it('ids are unique', () => {
    const ids = PARTNERS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('has no em dashes in copy', () => {
    const text = JSON.stringify([PARTNER_RECORDS, SPONSORSHIP_TIERS]);
    expect(text).not.toContain('—');
  });
  it('keeps production’s tier prices', () => {
    const price = (id: string, label: string) => SPONSORSHIP_TIERS.find((t) => t.id === id)?.prices.find((p) => p.label === label)?.amount;
    expect(price('champion', 'Yearly')).toBe('CHF 7’500');
    expect(price('builder', 'Monthly')).toBe('CHF 500');
    expect(price('friend', 'One-time')).toBe('CHF 400');
    expect(price('supporter', 'Yearly')).toBe('CHF 1’500');
    expect(price('host', 'Venue only')).toBe('Free');
  });
});

describe('withPartnerFallback', () => {
  it('uses Sanity partners whenever there are any, untouched', () => {
    const sanity: Partner[] = [{ id: 'acme', name: 'Acme', kinds: ['venue'], current: false }];
    expect(withPartnerFallback(sanity)).toEqual(sanity);
  });
  it('withdraws Ginetta and Code Blossom even when Sanity marks them current', () => {
    const partners = withPartnerFallback([
      { id: 'abc123', name: 'Code Blossom', kinds: ['community'], current: true },
      { id: 'stripe', name: 'Stripe', kinds: ['sponsor'], tier: 'builder', current: true },
    ]);
    expect(partners.map((p) => [p.name, p.current, !!p.delisted])).toEqual([
      ['Code Blossom', false, true],
      ['Stripe', true, false],
    ]);
    expect(groupPartners(partners).currentSponsors.map((p) => p.name)).toEqual(['Stripe']);
  });
  it('falls back to the production record when Sanity has no partners', () => {
    expect(withPartnerFallback([])).toBe(PARTNERS);
  });
});

describe('withEventPartners', () => {
  it('gives an event its host from its location and the supporters the records state', () => {
    const [sep, july, nov] = withEventPartners([ev('sep-2026', 'GetYourGuide'), ev('july-2026', 'Smallpdf AG'), ev('zurichjs-2nd-anniversary', 'SAE Institute Zurich')], PARTNERS);
    expect(sep!.hosts).toEqual(['getyourguide']);
    expect(eventSupporters(sep!, PARTNERS).map((s) => s.partner.name)).toEqual(['GetYourGuide', 'GYFF', 'FIN']);
    expect(july!.hosts).toEqual(['smallpdf']);
    expect(july!.supporters).toEqual([]);
    // A venue that is not a partner gets no host: nothing is guessed.
    expect(nov!.hosts).toEqual([]);
  });
  it('never overrides hosts or supporters an event already has', () => {
    const own = ev('sep-2026', 'GetYourGuide', { hosts: ['novu'], supporters: [{ partnerId: 'stripe', role: 'food' }] });
    const [e] = withEventPartners([own], PARTNERS);
    expect(e!.hosts).toEqual(['novu']);
    expect(e!.supporters).toEqual([{ partnerId: 'stripe', role: 'food' }]);
  });
  it('does not depend on the order of the records', () => {
    const [e] = withEventPartners([ev('sep-2026', 'GetYourGuide')], [...PARTNERS].reverse());
    expect(eventSupporters(e!, PARTNERS).map((s) => s.partner.name)).toEqual(['GetYourGuide', 'GYFF', 'FIN']);
  });
});

describe('venueHost', () => {
  it('matches the venue partner named in an event location', () => {
    expect(venueHost('novu ag – Webagentur Zürich', PARTNERS)).toBe('novu');
    expect(venueHost('ORBIZ Josef, Zürich', PARTNERS)).toBe('orbiz-josef');
    expect(venueHost('GetYourGuide Zurich', PARTNERS)).toBe('getyourguide');
    expect(venueHost('get your guide', PARTNERS)).toBe('getyourguide');
    expect(venueHost('Get\u00a0Your\u00a0Guide', PARTNERS)).toBe('getyourguide');
    expect(venueHost('Renovus', PARTNERS)).toBeUndefined();
    expect(venueHost('Ginetta, Zurich', PARTNERS)).toBe('ginetta');
    expect(venueHost('Josefwiese Park', PARTNERS)).toBeUndefined();
    expect(venueHost(undefined, PARTNERS)).toBeUndefined();
  });
});

describe('a partner record without a kind (invited, not paying yet)', () => {
  const p: Partner = { id: 'acme', name: 'Acme', kinds: [], current: false };
  it('is in no list until its sponsorship runs', () => {
    expect(Object.values(groupPartners([p])).flat()).toEqual([]);
  });
  it('is a current sponsor while it runs and a past one afterwards', () => {
    const row = { id: 's', companyName: 'Acme', website: null, tier: 'friend', partnerId: 'acme' };
    const after = (status: string) => groupPartners(applySponsorships([p], [{ ...row, status }]).partners);
    expect(after('active').currentSponsors.map((x) => x.name)).toEqual(['Acme']);
    expect(after('ended').pastSponsors.map((x) => x.name)).toEqual(['Acme']);
  });
});

describe('groupPartners on the production record', () => {
  const g = groupPartners(PARTNERS);
  const names = (l: Partner[]) => l.map((p) => p.name);
  it('lists current sponsors by tier, highest first', () => {
    expect(g.sponsorsByTier.map((t) => [t.tier, names(t.partners)])).toEqual([
      ['builder', ['Stripe']],
      ['friend', ['GYFF']],
      ['supporter', ['FIN']],
    ]);
  });
  it('separates venues, conference, community and supporting partners as production does', () => {
    expect(names(g.venues)).toEqual(['GetYourGuide', 'novu AG', 'Orbiz Josef Zurich', 'SAE Institute Zürich', 'Smallpdf'].sort((a, b) => a.localeCompare(b)));
    // iJS Munich is no longer a partner (owner, 19th November 2026); Web Zurich is shown again (owner, 25th November 2026).
    expect(names(g.conferences)).toEqual(['Grusp', 'Voxxed Days Zurich', 'WhatTheStack']);
    expect(names(g.communities)).toEqual(['Web Zurich']);
    // Current hosts: everyone who has hosted except Smallpdf.
    expect(names(g.venues.filter((p) => p.current))).toEqual(['GetYourGuide', 'novu AG', 'Orbiz Josef Zurich', 'SAE Institute Zürich']);
    expect(names(g.supporting)).toEqual(['JetBrains', 'Swiss Dev Jobs']);
  });
  it('keeps previous supporters out of the current lists', () => {
    expect(names([...g.pastSponsors, ...g.pastPartners])).toEqual([
      'AWS',
      'Cloudflare',
      'Digitec Galaxus',
      'Dynatrace',
      'Gatling',
      'ImageKit',
      'OnlyDust',
      'Platformatic',
      'Remotion',
      'Sentry',
      'Storyblok',
      'Supabase',
      'Vercel',
      'CityJS',
    ]);
    expect(names(g.currentSponsors)).not.toContain('Dynatrace');
  });
});

describe('owner decision of 2nd November 2026: Ginetta and Code Blossom are not promoted (Vercel is a past sponsor again, 4th November)', () => {
  const WITHDRAWN = ['Ginetta', 'Code Blossom'];
  it('are marked withdrawn and not current in the record', () => {
    for (const name of WITHDRAWN) {
      const p = PARTNERS.find((x) => x.name === name)!;
      expect(p.current, name).toBe(false);
      expect(isDelisted(p), name).toBe(true);
    }
  });
  it('appear in no partner list, current or previous', () => {
    const g = groupPartners(PARTNERS);
    const all = Object.values(g)
      .flatMap((v) => (Array.isArray(v) ? v : []))
      .flatMap((x: Partner | { partners: Partner[] }) => ('partners' in x ? x.partners : [x]));
    for (const name of WITHDRAWN) expect(all.map((p) => p.name)).not.toContain(name);
  });
  it('a past event they hosted still names them; an upcoming one does not', () => {
    const partners = PARTNERS;
    const events = withEventPartners([ev('early', 'Ginetta, Zurich'), ev('soon', 'Ginetta, Zurich')], partners);
    expect(eventThanks(events[0]!, partners, { past: true }).own.map((s) => s.partner.name)).toEqual(['Ginetta']);
    expect(eventThanks(events[1]!, partners, { past: false }).own).toEqual([]);
  });
});

describe('eventThanks', () => {
  const partners = PARTNERS;
  const events = withEventPartners([ev('sep-2026', 'GetYourGuide'), ev('july-2026', 'Smallpdf AG')], partners);
  it('an upcoming event adds this season’s sponsors after its own supporters, once each', () => {
    const t = eventThanks(events[0]!, partners, { past: false });
    expect(t.own.map((s) => s.partner.name)).toEqual(['GetYourGuide', 'GYFF', 'FIN']);
    expect(t.season.map((p) => p.name)).toEqual(['Stripe']);
  });
  it('a past event thanks only its own hosts and supporters', () => {
    const t = eventThanks(events[1]!, partners, { past: true });
    expect(t.own.map((s) => s.partner.name)).toEqual(['Smallpdf']);
    expect(t.season).toEqual([]);
  });
});

describe('the offering', () => {
  it('no longer promises a workshop (workshops are discontinued)', () => {
    expect(JSON.stringify(SPONSORSHIP_TIERS)).not.toMatch(/workshop/i);
  });
  it('yearly is ten times monthly for every tier (2 months free)', () => {
    const n = (s?: string) => Number(s?.replace(/\D/g, ''));
    for (const t of SPONSORSHIP_TIERS.filter((x) => x.id !== 'host')) {
      const yearly = t.prices.find((p) => p.label === 'Yearly')!;
      expect(n(yearly.amount), t.id).toBe(10 * n(t.prices.find((p) => p.label === 'Monthly')?.amount));
      expect(yearly.note).toBe('2 months free');
    }
  });
  it('states RSVPs as counts, never as a rate', () => {
    for (const r of REACH_STATS) expect(r.label).not.toMatch(/RSVP rate/);
  });
});
