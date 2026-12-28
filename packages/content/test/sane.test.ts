import { describe, expect, it, vi } from 'vitest';
import type { Event } from '@zurichjs/events';
import { attachSane, saneConfig, saneFromPrice, type RawEvent } from '../src/index.ts';

const ev = (id: string): Event => ({ id, slug: `slug-${id}`, title: id, status: 'scheduled', description: '', agenda: [], practical: [], photos: [] });
const raw = (id: string, sane?: RawEvent['sane']): RawEvent => ({ _id: id, id: `slug-${id}`, sane });
const linked = raw('a', { organization: 'zurichjs', event: 'november-2026' });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const saneAnswer = (state: string) => json({ event: { path: '/events/zurichjs/meetups/november-2026' }, registration: { state, capacity: 80, issued: 12 } });

describe('attachSane', () => {
  it('reads the public event and attaches its link and state', async () => {
    const fetchImpl = vi.fn(async () => saneAnswer('open'));
    const {
      events: [a],
    } = await attachSane([ev('a')], [linked], {}, { fetchImpl, log: () => {} });
    expect(fetchImpl).toHaveBeenCalledWith('https://api.sane.events/v1/public/events/zurichjs/november-2026', expect.anything());
    expect(a!.sane).toEqual({ url: 'https://sane.events/events/zurichjs/meetups/november-2026', state: 'open' });
  });

  it('uses SANE_API_URL and SANE_WEB_URL', async () => {
    const fetchImpl = vi.fn(async () => saneAnswer('sold_out'));
    const env = { SANE_API_URL: 'http://localhost:8787/', SANE_WEB_URL: 'http://localhost:3000' };
    const {
      events: [a],
    } = await attachSane([ev('a')], [linked], env, { fetchImpl, log: () => {} });
    expect(fetchImpl).toHaveBeenCalledWith('http://localhost:8787/v1/public/events/zurichjs/november-2026', expect.anything());
    expect(a!.sane).toEqual({ url: 'http://localhost:3000/events/zurichjs/meetups/november-2026', state: 'sold_out' });
    expect(saneConfig({})).toEqual({ apiUrl: 'https://api.sane.events', webUrl: 'https://sane.events' });
    expect(saneConfig({ SANE_ORGANIZATION: ' zurichjs ' }).organization).toBe('zurichjs');
  });

  it('only fetches events linked to Sane', async () => {
    const fetchImpl = vi.fn(async () => saneAnswer('open'));
    const { events } = await attachSane([ev('a'), ev('b'), ev('c')], [linked, raw('b'), raw('c', { organization: 'zurichjs', event: null })], {}, { fetchImpl, log: () => {} });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(events.map((e) => !!e.sane)).toEqual([true, false, false]);
  });

  const failures: [string, () => Promise<Response>][] = [
    ['a network error', async () => Promise.reject(new TypeError('fetch failed'))],
    ['a 404 (draft on Sane)', async () => json({ error: 'not_found' }, 404)],
    ['a body that is not JSON', async () => new Response('<html>', { status: 200 })],
    ['an answer without event.path', async () => json({ registration: { state: 'open' } })],
    ['an unknown registration state', async () => json({ event: { path: '/events/zurichjs/x' }, registration: { state: 'paused' } })],
  ];
  it.each(failures)('falls back to Meetup on %s, logging one line', async (_name, answer) => {
    const log = vi.fn();
    const {
      events: [a, b],
    } = await attachSane([ev('a'), ev('b')], [linked, raw('b')], {}, { fetchImpl: vi.fn(answer), log });
    expect(a).toEqual(ev('a'));
    expect(a!.sane).toBeUndefined();
    expect(b).toEqual(ev('b'));
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toMatch(/^\[sane\] zurichjs\/november-2026 for event "slug-a" could not be read/);
  });
});

/** A Sane with one organisation, `zurichjs`: what it lists, and each event by link name. */
function organisation(events: Record<string, { startsAt: string; kind?: string; state?: string; past?: true; event?: object; rest?: object }>) {
  const listed = (past: boolean) =>
    Object.entries(events)
      .filter(([, e]) => !!e.past === past)
      .map(([slug, e]) => ({ slug, startsAt: e.startsAt, path: `/events/zurichjs/${slug}`, ticketState: e.state === 'open' || !e.state ? 'free' : e.state }));
  return vi.fn(async (url: string | URL | Request) => {
    const { pathname: path, searchParams } = new URL(String(url));
    if (path === '/v1/public/organizations/zurichjs') {
      // As Sane does: every upcoming one each time, the past ones ten a page.
      const page = Number(searchParams.get('pastPage') ?? 1);
      const past = listed(true);
      return json({ upcoming: listed(false), past: past.slice((page - 1) * 10, page * 10), hasMorePast: past.length > page * 10 });
    }
    const slug = path.replace('/v1/public/events/zurichjs/', '');
    const e = events[slug];
    if (!e) return json({ code: 'not_found' }, 404);
    return json({
      event: { path: `/events/zurichjs/${slug}`, slug, kind: e.kind ?? 'meetup', title: `Sane ${slug}`, startsAt: e.startsAt, ...e.event },
      registration: { state: e.state ?? 'open' },
      ticketTypes: [{ priceAmountMinor: '0', priceCurrency: null }],
      ...e.rest,
    });
  }) as unknown as typeof fetch;
}

const own = { SANE_ORGANIZATION: 'zurichjs' };
const dated = (id: string, startsAt: string, over: Partial<Event> = {}): Event => ({ ...ev(id), startsAt, ...over });

describe('attachSane with an organisation of the site’s own', () => {
  const quiet = () => {};

  it('matches an event without a link by its day in Zurich, and takes its tickets on this site', async () => {
    // 23:30 UTC on the 3rd is the 4th in Zurich.
    const fetchImpl = organisation({ feb: { startsAt: '2027-02-03T23:30:00.000Z' } });
    const { events, links, states } = await attachSane([dated('a', '2027-02-04T18:00:00+01:00'), dated('b', '2027-02-05T18:00:00+01:00')], [], own, { fetchImpl, log: quiet });
    expect(events).toHaveLength(2);
    expect(events[0]!.sane).toEqual({ url: 'https://sane.events/events/zurichjs/feb', state: 'open', onSite: { event: 'feb' } });
    expect(events[1]!.sane).toBeUndefined();
    expect(links).toEqual({ feb: '/events/slug-a' });
    expect(states).toEqual({ feb: 'free' });
  });

  it('prefers the link in Sanity over the day, and falls back to the day when the link does not work', async () => {
    const fetchImpl = organisation({ one: { startsAt: '2027-02-04T17:00:00Z' }, two: { startsAt: '2027-03-04T17:00:00Z' } });
    const linkedToTwo = await attachSane([dated('a', '2027-02-04T18:00:00+01:00')], [raw('a', { organization: 'zurichjs', event: 'two' })], own, { fetchImpl, log: quiet });
    expect(linkedToTwo.events[0]!.sane!.onSite!.event).toBe('two');
    const log = vi.fn();
    const broken = await attachSane([dated('a', '2027-02-04T18:00:00+01:00')], [raw('a', { organization: 'zurichjs', event: 'gone' })], own, { fetchImpl, log });
    expect(broken.events[0]!.sane!.onSite!.event).toBe('one');
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('keeps the link out for an event of another organisation: its tickets are on Sane', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) =>
      String(url).endsWith('/organizations/zurichjs')
        ? json({ upcoming: [], past: [] })
        : json({ event: { path: '/events/friends/x', kind: 'meetup' }, registration: { state: 'open' } }),
    ) as unknown as typeof fetch;
    const { events } = await attachSane([dated('a', '2027-02-04T18:00:00+01:00')], [raw('a', { organization: 'friends', event: 'x' })], own, { fetchImpl, log: quiet });
    expect(events[0]!.sane).toEqual({ url: 'https://sane.events/events/friends/x', state: 'open' });
  });

  it('does not guess between two events on one day', async () => {
    const fetchImpl = organisation({ one: { startsAt: '2027-02-04T09:00:00Z', kind: 'workshop' }, two: { startsAt: '2027-02-04T17:00:00Z' } });
    const log = vi.fn();
    const { events } = await attachSane([dated('a', '2027-02-04T18:00:00+01:00')], [], own, { fetchImpl, log });
    expect(events[0]!.sane).toBeUndefined();
    expect(log.mock.calls[0]![0]).toContain('2 events of zurichjs are on 2027-02-04');
  });

  it('lists what Sanity does not have, from Sane, but no conference and nothing cancelled', async () => {
    const fetchImpl = organisation({
      hooks: {
        startsAt: '2027-03-10T12:00:00Z',
        kind: 'workshop',
        event: {
          title: 'Hooks in depth',
          description: 'Two parts.\n\nBring a laptop.',
          endsAt: '2027-03-10T16:00:00Z',
          venueName: 'Rosenau',
          venueAddress: 'Teststrasse 1, 8001 Zürich',
          beforeTheDay: 'Install Node.',
        },
        rest: {
          setup: {
            runOfShow: [{ time: '13:00', label: 'Doors open' }],
            sessions: [
              {
                title: 'Part two',
                time: '15:00',
                speakerName: 'Ada Muster',
                otherSpeakers: [{ name: 'Bo Beispiel' }],
                abstract: 'More hooks.',
                format: 'talk',
                durationMinutes: 45,
              },
              { title: 'Pizza', time: '14:30', format: 'break' },
            ],
          },
          ticketTypes: [
            { priceAmountMinor: '9000', priceCurrency: 'CHF' },
            { priceAmountMinor: '4950', priceCurrency: 'CHF' },
          ],
        },
      },
      conf: { startsAt: '2028-01-20T08:00:00Z', kind: 'conference' },
      off: { startsAt: '2027-04-10T12:00:00Z', state: 'cancelled' },
      bare: { startsAt: '2027-05-10T16:00:00Z', state: 'sold_out' },
      before: { startsAt: '2026-05-10T16:00:00Z', past: true },
    });
    const { events, links } = await attachSane([], [], own, { fetchImpl, log: quiet });
    expect(events.map((e) => e.slug)).toEqual(['hooks', 'bare']);
    expect(events[0]).toMatchObject({
      title: 'Hooks in depth',
      format: 'workshop',
      onlyOnSane: true,
      venue: { name: 'Rosenau', street: 'Teststrasse 1', zip: '8001', city: 'Zürich' },
      practical: [{ label: 'Before you come', value: 'Install Node.' }],
      sane: { onSite: { event: 'hooks', price: { amountMinor: '4950', currency: 'CHF', from: true } } },
    });
    expect(events[0]!.agenda.map((a) => [a.time, a.kind, a.title, a.note])).toEqual([
      ['13:00', 'doors', 'Doors open', undefined],
      ['14:30', 'break', 'Pizza', undefined],
      ['15:00', 'talk', 'Part two', 'With Ada Muster and Bo Beispiel.'],
    ]);
    // Nothing is made up for what Sane leaves out.
    expect(events[1]).toMatchObject({ status: 'full', agenda: [], practical: [], description: '' });
    expect(events[1]!.venue).toBeUndefined();
    expect(links).toEqual({
      hooks: '/events/hooks',
      bare: '/events/bare',
      conf: 'https://sane.events/events/zurichjs/conf',
      off: 'https://sane.events/events/zurichjs/off',
      before: 'https://sane.events/events/zurichjs/before',
    });
  });

  it('keeps two events of the same name apart', async () => {
    const fetchImpl = organisation({ 'slug-a': { startsAt: '2027-03-10T12:00:00Z' } });
    const { events } = await attachSane([dated('a', '2026-03-10T18:00:00+01:00')], [], own, { fetchImpl, log: quiet });
    expect(events.map((e) => e.slug)).toEqual(['slug-a', 'slug-a-2027-03-10']);
  });

  it('keeps the address of every past event, however many there are', async () => {
    const old = Object.fromEntries(Array.from({ length: 23 }, (_, i) => [`old-${i}`, { startsAt: `2025-01-${String(i + 1).padStart(2, '0')}T17:00:00Z`, past: true as const }]));
    const { links } = await attachSane([], [], own, { fetchImpl: organisation(old), log: quiet });
    expect(Object.keys(links)).toHaveLength(23);
    expect(links['old-22']).toBe('https://sane.events/events/zurichjs/old-22');
  });

  it('keeps the dated address of an event whose name another page has, once it is over', async () => {
    const fetchImpl = organisation({ 'slug-a': { startsAt: '2027-03-10T12:00:00Z', past: true } });
    const { links } = await attachSane([dated('a', '2026-03-10T18:00:00+01:00')], [], own, { fetchImpl, log: quiet });
    expect(links['slug-a-2027-03-10']).toBe('https://sane.events/events/zurichjs/slug-a');
  });

  it('leaves out what is no address: links become lines of _redirects', async () => {
    const past = [
      { slug: 'x', startsAt: '2025-01-01T17:00:00Z', path: '/events/zurichjs/x 200\n/* https://evil.test 301' },
      { slug: 'y /* https://evil.test', startsAt: '2025-01-02T17:00:00Z', path: '/events/zurichjs/y' },
      { slug: 'z', startsAt: '2025-01-03T17:00:00Z', path: '//evil.test' },
      { slug: 'fine', startsAt: '2025-01-04T17:00:00Z', path: '/events/zurichjs/fine' },
    ];
    const { links } = await attachSane([], [], own, { fetchImpl: vi.fn(async () => json({ upcoming: [], past })), log: quiet });
    expect(links).toEqual({ fine: 'https://sane.events/events/zurichjs/fine' });
  });

  it('knows what a ticket takes: an account, or answers', async () => {
    const fetchImpl = organisation({ feb: { startsAt: '2027-02-04T17:00:00Z', rest: { needsAccount: true, questions: [{ required: false }, { required: true }] } } });
    const { events } = await attachSane([], [], own, { fetchImpl, log: quiet });
    expect(events[0]!.sane!.onSite).toEqual({ event: 'feb', needsAccount: true, hasQuestions: true });
  });

  it('follows Sane on a scheduled event, and the organisers’ own word on any other', async () => {
    const fetchImpl = organisation({ a: { startsAt: '2027-02-04T17:00:00Z', state: 'not_open_yet' }, b: { startsAt: '2027-03-04T17:00:00Z', state: 'sold_out' } });
    const { events } = await attachSane([dated('a', '2027-02-04T18:00:00+01:00'), dated('b', '2027-03-04T18:00:00+01:00', { status: 'postponed' })], [], own, {
      fetchImpl,
      log: quiet,
    });
    expect(events.map((e) => e.status)).toEqual(['rsvp-soon', 'postponed']);
  });

  it.each([
    ['the list cannot be read', async () => Promise.reject(new TypeError('fetch failed'))],
    ['the list is not what we expect', async () => json({ hello: true })],
  ] as [string, () => Promise<Response>][])('leaves every event on Meetup when %s', async (_name, answer) => {
    const log = vi.fn();
    const before = [dated('a', '2027-02-04T18:00:00+01:00')];
    expect(await attachSane(before, [], own, { fetchImpl: vi.fn(answer), log })).toEqual({ events: before, links: {}, states: {} });
    expect(log).toHaveBeenCalledTimes(1);
  });
});

describe('a production build with an organisation of its own', () => {
  const production = { ...own, CONTEXT: 'production' };
  const feb = { feb: { startsAt: '2027-02-04T17:00:00Z' } };
  const pause = async () => {};

  it('fails when Sane cannot be read, after asking a few times', async () => {
    const down = vi.fn(async () => Promise.reject(new TypeError('fetch failed')));
    await expect(attachSane([ev('a')], [linked], production, { fetchImpl: down, log: () => {}, pause })).rejects.toThrow('the events of zurichjs could not be read');
    expect(down.mock.calls.filter(([url]: unknown[]) => String(url).endsWith('/organizations/zurichjs'))).toHaveLength(3);
  });

  it('fails when an event Sane lists cannot be read', async () => {
    const sane = organisation(feb);
    const fetchImpl = (async (url: string) => (url.includes('/events/') ? json({}, 503) : sane(url))) as unknown as typeof fetch;
    await expect(attachSane([], [], production, { fetchImpl, log: () => {}, pause })).rejects.toThrow('zurichjs/feb could not be read (HTTP 503)');
  });

  it('goes on when Sane answers the second time', async () => {
    const sane = organisation(feb);
    let calls = 0;
    const fetchImpl = (async (url: string) => (++calls === 1 ? json({}, 502) : sane(url))) as unknown as typeof fetch;
    expect((await attachSane([], [], production, { fetchImpl, log: () => {}, pause })).events.map((e) => e.slug)).toEqual(['feb']);
  });

  it('needs no Sane without an organisation, whatever an event links to', async () => {
    const fetchImpl = vi.fn(async () => Promise.reject(new TypeError('fetch failed')));
    expect((await attachSane([ev('a')], [linked], { CONTEXT: 'production' }, { fetchImpl, log: () => {}, pause })).events).toEqual([ev('a')]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('saneFromPrice', () => {
  it('has no price when any ticket is free, or when currencies differ', () => {
    expect(saneFromPrice([{ priceAmountMinor: '2500', priceCurrency: 'CHF' }])).toEqual({ amountMinor: '2500', currency: 'CHF' });
    expect(
      saneFromPrice([
        { priceAmountMinor: '2500', priceCurrency: 'CHF' },
        { priceAmountMinor: '0', priceCurrency: null },
      ]),
    ).toBeUndefined();
    expect(
      saneFromPrice([
        { priceAmountMinor: '2500', priceCurrency: 'CHF' },
        { priceAmountMinor: '2000', priceCurrency: 'EUR' },
      ]),
    ).toBeUndefined();
    expect(saneFromPrice([])).toBeUndefined();
  });
});
