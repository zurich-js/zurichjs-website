/** The rules of the partner form (components/islands/partner-setup.ts). */
import type { Status } from '@zurichjs/sponsorship';
import { describe, expect, it } from 'vitest';
import { addSponsorshipHref, decidedBy, flagsOf, hostOf, needsSponsorship, setupItems, shownNow, shownOf, titles, SHOWN } from '../src/components/islands/partner-setup.ts';
import type { PartnerView } from '../src/server/partner-admin.ts';

const partner = (over: Partial<PartnerView> = {}): PartnerView => ({
  id: 'fin',
  name: 'FIN',
  url: null,
  kinds: ['sponsor'],
  tier: null,
  current: false,
  delisted: false,
  locked: false,
  description: null,
  blurb: null,
  allowReferrer: false,
  logoBackground: null,
  logoKnockout: false,
  venueNames: [],
  supportedEvents: [],
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  logos: { colour: null, mono: null },
  ...over,
});
const logo = { colour: { src: '/l.svg' } as PartnerView['logos']['colour'], mono: null };
const is = (...statuses: Status[]) => statuses.map((status) => ({ status, ran: status !== 'pending' }));
const meetups = [
  { slug: 'sep', title: 'September', date: null, location: 'novu ag, Zürich', ownHosts: false, ownSupporters: false },
  { slug: 'oct', title: 'October', date: null, location: 'Renovus', ownHosts: false, ownSupporters: false },
  { slug: 'nov', title: 'November', date: null, location: null, ownHosts: false, ownSupporters: false },
];
const published = { meetups, failed: false };

describe('how a partner is shown', () => {
  it('is one choice, kept as the two flags', () => {
    for (const s of SHOWN) expect(shownOf(flagsOf(s))).toBe(s);
    expect(flagsOf('hidden')).toEqual({ current: false, delisted: true });
    // Both flags, from before there was one choice: the site shows them nowhere.
    expect(shownOf({ current: true, delisted: true })).toBe('hidden');
  });

  it('is decided by a running or ended sponsorship, as the site does', () => {
    expect(decidedBy(['sponsor'], is('ended', 'active'))).toBe('running');
    expect(decidedBy(['venue'], is('past_due'))).toBe('running');
    expect(decidedBy(['sponsor'], is('ended'))).toBe('ended');
    expect(decidedBy(['sponsor', 'venue'], is('ended'))).toBeNull();
    expect(decidedBy([], is('pending'))).toBe('waiting');
    expect(decidedBy(['sponsor'], is('pending'))).toBe('starting');
    expect(decidedBy(['sponsor'], [])).toBe('none');
    expect(decidedBy(['sponsor', 'venue'], [])).toBeNull();
    expect(decidedBy([], [])).toBeNull();
    // Ended before it ran: the site does not count it, and nothing is waiting any more.
    expect(decidedBy(['sponsor'], [{ status: 'ended', ran: false }])).toBe('none');
    expect(decidedBy([], [{ status: 'ended', ran: false }])).toBeNull();
    expect(shownNow(partner(), 'running')).toBe('current');
    for (const decided of ['ended', 'starting', 'none'] as const) expect(shownNow(partner({ current: true }), decided)).toBe('past');
    expect(shownNow(partner({ delisted: true }), 'running')).toBe('hidden');
    expect(shownNow(partner({ kinds: [] }), null)).toBeNull();
  });

  it('offers to add a sponsorship where one is missing, with the partner and company filled in', () => {
    expect(needsSponsorship(['sponsor'], [])).toBe(true);
    expect(needsSponsorship(['sponsor', 'venue'], is('ended'))).toBe(true);
    // A host whose sponsorship ended.
    expect(needsSponsorship(['venue'], is('ended'))).toBe(true);
    for (const status of ['pending', 'active', 'past_due', 'ending'] as const) expect(needsSponsorship(['sponsor'], is('ended', status))).toBe(false);
    expect(needsSponsorship(['venue'], [])).toBe(false);
    expect(needsSponsorship(['venue'], [{ status: 'ended', ran: false }])).toBe(false);
    expect(addSponsorshipHref({ id: 'fin', name: 'FIN & Söhne' })).toBe('/admin/sponsors?add=new&partner=fin&company=FIN+%26+S%C3%B6hne');
  });
});

describe('the meetups a host name matches', () => {
  const novu = partner({ id: 'novu', name: 'novu', kinds: ['venue'], venueNames: ['novu'] });
  it('are the ones the site makes them the host of', () => {
    expect(hostOf('novu', ['Novu AG'], meetups, [novu]).hosts.map((m) => m.slug)).toEqual(['sep']);
    expect(hostOf('novu', ['novus'], meetups, [novu])).toEqual({ hosts: [], taken: [], own: [] });
    expect(hostOf('novu', [], meetups, [novu]).hosts).toEqual([]);
  });
  it('are not the ones another partner is already the host of', () => {
    const r = hostOf('fin', ['novu'], meetups, [novu, partner()]);
    expect(r.hosts).toEqual([]);
    expect(r.taken).toMatchObject([{ slug: 'sep', by: { name: 'novu' } }]);
  });
  it('are not the ones with their own hosts in Sanity', () => {
    const own = meetups.map((m) => ({ ...m, ownHosts: true }));
    expect(hostOf('novu', ['novu'], own, [novu])).toMatchObject({ hosts: [], taken: [], own: [{ slug: 'sep' }] });
  });
  it('are listed by name, the first three', () => {
    expect(titles(meetups)).toBe('September, October, November');
    expect(titles([...meetups, ...meetups])).toBe('September, October, November and 3 more');
  });
});

describe('the setup list', () => {
  const open = (p: PartnerView, decided: Parameters<typeof setupItems>[1] = null, pub: Parameters<typeof setupItems>[2] = published) =>
    setupItems(p, decided, pub, [])
      .filter((i) => !i.done)
      .map((i) => i.key);
  it('asks for the logo, what they do and the website, each with one action', () => {
    expect(open(partner({ kinds: [] }))).toEqual(['logo', 'shown', 'website']);
    expect(setupItems(partner({ kinds: [] }), null, published, []).every((i) => !!i.action)).toBe(true);
    expect(open(partner({ logos: logo, url: 'https://fin.ch/', current: true }))).toEqual([]);
  });
  it('asks a host for a meetup, by location or by what they supported', () => {
    const host = partner({ kinds: ['venue'], logos: logo, url: 'https://fin.ch/' });
    expect(open(host)).toEqual(['host']);
    expect(open({ ...host, venueNames: ['novu'] })).toEqual([]);
    expect(open({ ...host, supportedEvents: [{ event: 'sep', role: 'venue' }] })).toEqual([]);
    const own = { meetups: meetups.map((m) => ({ ...m, ownSupporters: true })), failed: false };
    expect(open({ ...host, supportedEvents: [{ event: 'sep', role: 'venue' }] }, null, own)).toEqual(['host']);
    // Never done because the meetups did not load.
    expect(open({ ...host, venueNames: ['novu'] }, null, { meetups: null, failed: true })).toEqual(['host']);
  });
  it('asks nothing of an invited sponsor before the sponsorship starts, and nothing of a hidden partner', () => {
    expect(open(partner({ kinds: [] }), 'waiting')).toEqual(['logo', 'website']);
    expect(setupItems(partner({ delisted: true }), null, published, [])).toEqual([]);
  });
});
