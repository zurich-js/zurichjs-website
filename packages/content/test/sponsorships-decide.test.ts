/** Only a running sponsorship makes a current sponsor (owner, 30th November 2026), and when that rule applies. */
import { eventThanks, groupPartners, homePartners, previousPartners, type Event, type Partner } from '@zurichjs/events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PARTNERS, applySponsorships, loadContent, resetContentCache, type ContentDatabase, type SiteContent, type SponsorshipRow } from '../src/index.ts';

const row = (partnerId: string | null, over: Partial<SponsorshipRow> = {}): SponsorshipRow => ({
  id: `s-${partnerId}`,
  companyName: partnerId ?? 'Solo',
  website: null,
  tier: 'builder',
  status: 'active',
  partnerId,
  ...over,
});
const ended = (partnerId: string) => row(partnerId, { status: 'ended' });
const partner = (id: string, kinds: Partner['kinds'], over: Partial<Partner> = {}): Partner => ({ id, name: id, kinds, current: true, ...over });
const decide = (partners: Partner[], rows: SponsorshipRow[], events: Event[] = []) => applySponsorships(partners, rows, events, { decide: true });
const find = (list: Partner[], id: string) => list.find((p) => p.id === id)!;
const ids = (list: Partner[]) => list.map((p) => p.id);
/** Where the site lists a partner, once per place. */
const places = (partners: Partner[], id: string) => {
  const home = homePartners(partners);
  const g = groupPartners(partners);
  const count = (...lists: Partner[][]) => lists.flat().filter((p) => p.id === id).length;
  return {
    home: (Object.keys(home) as (keyof typeof home)[]).filter((k) => ids(home[k]).includes(id)),
    homeTimes: count(...Object.values(home)),
    partnersPage: count(g.currentSponsors, g.venues, g.conferences, g.communities, g.supporting, previousPartners(partners)),
  };
};

describe('only a running sponsorship makes a current sponsor', () => {
  it('a sponsor without one is a past sponsor without a tier, whatever its record says', () => {
    const { partners } = decide([partner('stripe', ['sponsor'], { tier: 'builder' })], []);
    expect(partners[0]).not.toHaveProperty('tier');
    expect(ids(groupPartners(partners).currentSponsors)).toEqual([]);
    expect(ids(groupPartners(partners).pastSponsors)).toEqual(['stripe']);
    expect(places(partners, 'stripe')).toEqual({ home: ['past'], homeTimes: 1, partnersPage: 1 });
    expect(eventThanks({}, partners, { past: false }).season).toEqual([]);
  });

  it('a pending sponsorship is not one, and nobody else has a tier either', () => {
    const { partners } = decide([partner('fin', ['sponsor'], { tier: 'friend' }), partner('novu', ['venue'], { tier: 'champion' })], [row('fin', { status: 'pending' })]);
    expect(partners.map((p) => p.tier)).toEqual([undefined, undefined]);
    expect(ids(groupPartners(partners).currentSponsors)).toEqual([]);
    expect(find(partners, 'novu')).toEqual(partner('novu', ['venue']));
  });

  it.each(['active', 'past_due', 'ending'])('%s is one: current, at its tier', (status) => {
    const { partners } = decide([partner('stripe', ['sponsor'], { current: false, tier: 'supporter' })], [row('stripe', { status })]);
    expect(partners[0]).toMatchObject({ current: true, tier: 'builder' });
    expect(partners[0]).not.toHaveProperty('pastSponsor');
    expect(places(partners, 'stripe')).toEqual({ home: ['sponsors'], homeTimes: 1, partnersPage: 1 });
  });

  it('a running one that is not linked makes nobody current, and the note says what to do', () => {
    const { partners, notes } = decide([partner('Stripe', ['sponsor'], { tier: 'builder' })], [row(null, { companyName: 'Stripe' })]);
    expect(ids(groupPartners(partners).currentSponsors)).toEqual([]);
    expect(notes.join()).toContain('not shown as a current sponsor until');
  });

  it('never brings back a partner withdrawn from promotion, and leaves one without a kind alone', () => {
    const { partners } = decide([partner('ginetta', ['sponsor', 'venue'], { current: false, delisted: true }), partner('acme', [], { current: false })], [ended('ginetta')]);
    expect(Object.values(groupPartners(partners)).flat()).toEqual([]);
  });
});

describe('a past sponsor with other roles', () => {
  const KINDS: Partner['kinds'][] = [['venue'], ['food'], ['community'], ['conference'], ['supporting'], ['venue', 'conference'], ['food', 'community', 'supporting']];
  const cases = KINDS.flatMap((kinds) =>
    [true, false].flatMap((current) => [
      // The last sponsorship ended, on a record with and without Sponsor; and no sponsorship at all.
      { kinds, current, rows: [ended('acme')], as: 'ended' },
      { kinds: ['sponsor' as const, ...kinds], current, rows: [ended('acme')], as: 'ended, Sponsor' },
      { kinds: ['sponsor' as const, ...kinds], current, rows: [], as: 'none, Sponsor' },
    ]),
  );
  it.each(cases)('$kinds, current $current, $as: past sponsor, other roles as they were, listed once', ({ kinds, current, rows }) => {
    const { partners } = decide([partner('acme', kinds, { current, tier: 'friend' })], rows);
    const [p] = partners;
    expect(p).toMatchObject({ pastSponsor: true, current });
    expect([...p!.kinds].sort()).toEqual([...new Set(['sponsor', ...kinds])].sort());
    expect(p).not.toHaveProperty('tier');
    const g = groupPartners(partners);
    expect(ids(g.currentSponsors)).toEqual([]);
    expect(ids(g.pastSponsors)).toEqual(['acme']);
    const host = kinds.includes('venue') || kinds.includes('food');
    expect(ids(g.venues)).toEqual(host ? ['acme'] : []);
    expect(ids([...g.conferences, ...g.communities, ...g.supporting])).toEqual(current && !host ? ['acme'] : []);
    expect(places(partners, 'acme')).toEqual({ home: [current ? (host ? 'sponsors' : 'partners') : 'past'], homeTimes: 1, partnersPage: 1 });
    expect(eventThanks({}, partners, { past: false }).season).toEqual([]);
  });

  it('runs again: a current sponsor, listed once, with the sponsors only', () => {
    const { partners } = decide([partner('acme', ['venue', 'conference'])], [ended('acme'), row('acme', { id: 'b' })]);
    expect(partners[0]).not.toHaveProperty('pastSponsor');
    expect(places(partners, 'acme')).toEqual({ home: ['sponsors'], homeTimes: 1, partnersPage: 1 });
  });

  it('a past meetup still names it as its host and its sponsor, an upcoming one as its host only once', () => {
    const { partners } = decide([partner('acme', ['venue', 'sponsor'])], [ended('acme')]);
    const ev = { hosts: ['acme'], supporters: [] };
    for (const past of [true, false]) expect(eventThanks(ev, partners, { past })).toMatchObject({ own: [{ partner: { id: 'acme' }, role: 'venue' }], season: [] });
  });
});

describe('when the rule applies', () => {
  const seed = (): Partner[] => PARTNERS.map((p) => ({ ...p }));
  const content = (over: Partial<SiteContent> = {}) => ({ source: 'sanity', events: [], partners: seed(), ...over }) as unknown as SiteContent;
  const load = async (db: ContentDatabase | undefined, env: Record<string, string> = { CONTEXT: 'production' }, from = content()) => {
    resetContentCache();
    return (await loadContent(env, async () => from, db)).partners;
  };
  const lists = (partners: Partner[]) => groupPartners(partners);
  const down = async () => Promise.reject(new Error('connect ECONNREFUSED'));

  beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => undefined));
  afterEach(() => {
    vi.restoreAllMocks();
    resetContentCache();
  });

  it('records from the database and the sponsorships read: only running sponsorships count', async () => {
    const none = await load({ partners: async () => seed(), sponsorships: async () => [] });
    expect(ids(lists(none).currentSponsors)).toEqual([]);
    expect(ids(lists(none).pastSponsors)).toEqual(expect.arrayContaining(['stripe', 'gyff', 'fin']));
    expect(none.filter((p) => p.tier)).toEqual([]);
    const one = await load({ partners: async () => seed(), sponsorships: async () => [row('stripe')] });
    expect(ids(lists(one).currentSponsors)).toEqual(['stripe']);
    // Hosts and partners stay where they are.
    for (const key of ['venues', 'conferences', 'communities', 'supporting'] as const) expect(ids(lists(one)[key])).toEqual(ids(lists(PARTNERS)[key]));
  });

  it('one record in the table is enough', async () => {
    const p = await load({ partners: async () => [find(PARTNERS, 'novu')], sponsorships: async () => [] });
    expect(ids(lists(p).currentSponsors)).toEqual([]);
  });

  it.each([
    ['an empty table', { partners: async () => [], sponsorships: async () => [] }],
    ['no database', { partners: async () => null, sponsorships: async () => null }],
    ['the partners cannot be read', { partners: down, sponsorships: async () => [] }],
    ['the sponsorships cannot be read', { partners: async () => seed(), sponsorships: down }],
    ['no sponsorships reader', { partners: async () => seed() }],
    ['no partners reader', { sponsorships: async () => [] }],
    ['nothing readable', { partners: down, sponsorships: down }],
  ] as [string, ContentDatabase][])('%s: the list stands as it is', async (_, db) => {
    expect(await load(db)).toEqual(PARTNERS);
  });

  it('an empty table with an ended sponsorship: exactly as before', async () => {
    const p = await load({ partners: async () => [], sponsorships: async () => [ended('gyff'), ended('sae-institute')] });
    expect(find(p, 'stripe')).toEqual(find(PARTNERS, 'stripe'));
    expect(find(p, 'sae-institute')).toEqual(find(PARTNERS, 'sae-institute'));
    expect(p.some((x) => x.pastSponsor)).toBe(false);
  });

  it('sample content without a database stays as it is', async () => {
    expect(await load(undefined, { CONTENT_SOURCE: 'sample' })).toEqual((await load({}, { CONTENT_SOURCE: 'sample' })) as Partner[]);
    expect(ids(lists(await load(undefined, { CONTENT_SOURCE: 'sample' })).currentSponsors)).toEqual(ids(lists(PARTNERS).currentSponsors));
  });
});

describe('the pages without the rule', () => {
  it('list the partners in code exactly as before', () => {
    const g = groupPartners(PARTNERS);
    expect(homePartners(PARTNERS)).toEqual({
      sponsors: [...g.currentSponsors, ...g.venues.filter((p) => p.current)],
      partners: [...g.conferences, ...g.communities, ...g.supporting],
      past: [...g.pastSponsors, ...g.venues.filter((p) => !p.current), ...g.pastPartners].sort((a, b) => a.name.localeCompare(b.name)),
    });
    expect(previousPartners(PARTNERS)).toEqual([...g.pastSponsors, ...g.pastPartners]);
  });
});
