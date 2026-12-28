/**
 * Events and tickets on Sane, read at build time (docs/domains/events/overview.md).
 *
 * An event is on Sane by its link in Sanity (`events.sane`). When the site has an organisation of
 * its own there (`SANE_ORGANIZATION`), an event without a link that works is matched by its
 * calendar day in Zurich instead, tickets for that organisation's events are taken on this site
 * (`sane.onSite`), and its upcoming events that Sanity does not have are listed too. Conferences are
 * not: they have a site of their own.
 *
 * A failure (network, timeout, 404 for a draft, an unexpected answer) logs one line and leaves
 * `sane` unset: the event then hands off to Meetup.
 *
 * One case is different: a production build of a site with its own organisation. Pages and redirects of
 * events that only Sane knows exist because Sane was read, so building without it would turn addresses
 * people already have into 404s. That build asks a few times and then fails, and Netlify keeps serving the
 * last one.
 */
import { inferKind, ticketState, zurichDay, type AgendaItem, type Event, type EventFormat, type SaneEvent, type SaneOnSite, type SaneRegistrationState } from '@zurichjs/events';
import { parseAddress, type RawEvent } from './map.ts';
import { saneConfig, type SaneSettings } from './sane-settings.ts';

type Env = Record<string, string | undefined>;

const STATES: SaneRegistrationState[] = ['open', 'not_open_yet', 'sold_out', 'closed', 'ended', 'cancelled'];
const FORMATS: EventFormat[] = ['meetup', 'workshop', 'hackathon'];
const TIMEOUT_MS = 8_000;
/** How often a build that needs Sane asks, and how long it waits in between. */
const ATTEMPTS = 3;
const PAUSE_MS = 5_000;
/** The same as Sane's own link names, and as a URL segment here. */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** A path on Sane's own site, as text that can go into a line of _redirects. */
const PATH = /^\/(?!\/)[^\s\\]*$/;

interface SaneRef {
  organization: string;
  event: string;
}

const saneRef = (r: RawEvent): SaneRef | undefined =>
  r.sane?.organization?.trim() && r.sane.event?.trim() ? { organization: r.sane.organization.trim(), event: r.sane.event.trim() } : undefined;

/** The parts of Sane's public event a build uses. Everything but the path and the state is optional: the site must not trust it. */
interface PublicEvent {
  event?: {
    path?: string;
    slug?: string;
    kind?: string;
    title?: string;
    description?: string;
    attendance?: string;
    venueName?: string;
    venueAddress?: string;
    beforeTheDay?: string;
    startsAt?: string;
    endsAt?: string;
  };
  setup?: {
    prerequisites?: string;
    whatToBring?: string;
    runOfShow?: { time?: string; label?: string }[];
    sessions?: {
      title?: string;
      speakerName?: string;
      otherSpeakers?: { name?: string }[];
      abstract?: string;
      format?: string;
      time?: string;
      durationMinutes?: number;
    }[];
  };
  registration?: { state?: string };
  needsAccount?: boolean;
  questions?: { required?: boolean }[];
  sellsPaidTickets?: boolean;
  ticketTypes?: { priceAmountMinor?: string; priceCurrency?: string | null; availability?: string }[];
}

interface ReadEvent {
  body: PublicEvent;
  url: string;
  state: SaneRegistrationState;
}

/** Sane did not answer, or says it cannot now. Anything else is an answer, and asking again gives the same one. */
class SaneUnavailable extends Error {}

async function readJson(url: string, fetchImpl: typeof fetch): Promise<unknown> {
  const res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((cause: Error) => {
    throw new SaneUnavailable(cause.message, { cause });
  });
  if (res.status >= 500 || res.status === 429) throw new SaneUnavailable(`HTTP ${res.status}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Asks again while Sane is unavailable. */
async function insisting<T>(read: () => Promise<T>, pause: (ms: number) => Promise<unknown>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (err) {
      if (!(err instanceof SaneUnavailable) || attempt >= ATTEMPTS) throw err;
      await pause(PAUSE_MS * attempt);
    }
  }
}

/** Reads one event from Sane's public API. Throws on anything but a well-formed answer. */
async function readEvent(ref: SaneRef, { apiUrl, webUrl }: SaneSettings, fetchImpl: typeof fetch): Promise<ReadEvent> {
  const body = (await readJson(`${apiUrl}/v1/public/events/${encodeURIComponent(ref.organization)}/${encodeURIComponent(ref.event)}`, fetchImpl)) as PublicEvent | null;
  const path = body?.event?.path;
  const state = body?.registration?.state;
  if (!body || typeof path !== 'string' || !PATH.test(path)) throw new Error('no event.path in the answer');
  if (!STATES.includes(state as SaneRegistrationState)) throw new Error(`unknown registration.state ${JSON.stringify(state)}`);
  return { body, url: `${webUrl}${path}`, state: state as SaneRegistrationState };
}

interface ListedEvent {
  slug: string;
  startsAt: string;
  path: string;
  ticketState: string;
}

interface Listing {
  upcoming: ListedEvent[];
  past: ListedEvent[];
}

/** Both parts of an address end up in _redirects and in links, so anything that is not one is left out. */
const isListed = (e: Partial<ListedEvent> | null): e is ListedEvent =>
  typeof e?.slug === 'string' && SLUG.test(e.slug) && typeof e.path === 'string' && PATH.test(e.path) && typeof e.startsAt === 'string' && !Number.isNaN(Date.parse(e.startsAt));

/** Sane's own limit for `pastPage`, so a wrong `hasMorePast` cannot keep a build going. */
const LAST_PAGE = 10_000;

/** The organisation's published events: every upcoming one, and every past one, which Sane lists in pages. */
async function readOrganization(organization: string, { apiUrl }: SaneSettings, read: (url: string) => Promise<unknown>): Promise<Listing> {
  const url = `${apiUrl}/v1/public/organizations/${encodeURIComponent(organization)}`;
  const listing: Listing = { upcoming: [], past: [] };
  for (let page = 1; page <= LAST_PAGE; page++) {
    const body = (await read(page === 1 ? url : `${url}?pastPage=${page}`)) as { upcoming?: unknown; past?: unknown; hasMorePast?: unknown } | null;
    if (!Array.isArray(body?.upcoming)) throw new Error('no upcoming events in the answer');
    if (page === 1) listing.upcoming = body.upcoming.filter(isListed);
    const past = Array.isArray(body.past) ? body.past : [];
    listing.past.push(...past.filter(isListed));
    if (body.hasMorePast !== true || !past.length) break;
  }
  return listing;
}

/** The lowest price, when every ticket has one in the same currency. */
export function saneFromPrice(types: PublicEvent['ticketTypes']): SaneOnSite['price'] {
  const prices = (types ?? []).map((t) =>
    /^[1-9]\d*$/.test(t.priceAmountMinor ?? '') && t.priceCurrency ? { minor: BigInt(t.priceAmountMinor!), currency: t.priceCurrency } : null,
  );
  const first = prices[0];
  if (!first || prices.some((p) => !p || p.currency !== first.currency)) return undefined;
  const sorted = prices.map((p) => p!.minor).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { amountMinor: String(sorted[0]), currency: first.currency, ...(sorted.at(-1) !== sorted[0] ? { from: true as const } : {}) };
}

const saneEvent = (read: ReadEvent, onSite?: string): SaneEvent => {
  const price = onSite ? saneFromPrice(read.body.ticketTypes) : undefined;
  const state = onSite ? ticketState(read.state, read.body.ticketTypes ?? [], !!read.body.sellsPaidTickets) : read.state;
  if (!onSite) return { url: read.url, state };
  return {
    url: read.url,
    state,
    onSite: {
      event: onSite,
      ...(price ? { price } : {}),
      ...(read.body.needsAccount ? { needsAccount: true as const } : {}),
      ...(read.body.questions?.some((q) => q.required) ? { hasQuestions: true as const } : {}),
    },
  };
};

const text = (v: string | undefined) => v?.trim() || undefined;

/** The programme as the organisers wrote it on Sane, in order of time. No time is estimated. */
function programme(setup: PublicEvent['setup']): AgendaItem[] {
  const lines: AgendaItem[] = (setup?.runOfShow ?? []).flatMap((l) =>
    text(l.label) ? [{ time: text(l.time) ?? '', kind: inferKind({ title: l.label }), title: l.label!.trim() }] : [],
  );
  const sessions: AgendaItem[] = (setup?.sessions ?? []).flatMap((s): AgendaItem[] => {
    const title = text(s.title);
    if (!title) return [];
    const time = text(s.time) ?? '';
    if (s.format === 'break') return [{ time, kind: 'break', title }];
    const speakers = [text(s.speakerName), ...(s.otherSpeakers ?? []).map((o) => text(o.name))].filter((n): n is string => !!n);
    return [
      {
        time,
        kind: 'talk',
        title,
        note: speakers.length ? `With ${speakers.join(' and ')}.` : undefined,
        talk: {
          // Sane's speakers are names, not profiles on this site: they are in the note.
          speakerIds: [],
          title,
          description: text(s.abstract),
          format: s.format === 'lightning_talk' ? 'lightning' : 'talk',
          durationMin: s.durationMinutes ?? 0,
        },
      },
    ];
  });
  const all = [...lines, ...sessions];
  // An untimed line has no place among timed ones, so the order is kept as written.
  return all.every((l) => /^\d{2}:\d{2}$/.test(l.time)) ? all.sort((a, b) => a.time.localeCompare(b.time)) : all;
}

/** An event Sanity does not have, from what Sane says. What Sane leaves out stays out. */
function eventFromSane(read: ReadEvent, listed: ListedEvent, slug: string): Event | undefined {
  const e = read.body.event!;
  const format = FORMATS.find((f) => f === e.kind);
  const title = text(e.title);
  if (!format || !title) return undefined;
  const online = e.attendance === 'online';
  const venue = online ? undefined : text(e.venueName);
  return {
    id: `sane.${listed.slug}`,
    slug,
    title,
    ...(format === 'meetup' ? {} : { format }),
    ...(online ? { online: true as const } : {}),
    onlyOnSane: true,
    status: 'scheduled',
    startsAt: listed.startsAt,
    endsAt: text(e.endsAt),
    venue: venue ? { name: venue, ...parseAddress(text(e.venueAddress)) } : undefined,
    description: text(e.description) ?? '',
    agenda: programme(read.body.setup),
    practical: [
      { label: 'Before you come', value: text(e.beforeTheDay) },
      { label: 'What to know already', value: text(read.body.setup?.prerequisites) },
      { label: 'What to bring', value: text(read.body.setup?.whatToBring) },
    ].filter((x): x is { label: string; value: string } => !!x.value),
    photos: [],
    sane: saneEvent(read, listed.slug),
  };
}

/** Sane decides who still gets a ticket, so a scheduled event follows it. Every other status is an organiser's word in Sanity. */
function followSane(ev: Event): Event {
  if (!ev.sane?.onSite || ev.status !== 'scheduled') return ev;
  if (ev.sane.state === 'sold_out') return { ...ev, status: 'full' };
  if (ev.sane.state === 'not_open_yet') return { ...ev, status: 'rsvp-soon' };
  return ev;
}

export interface SaneContent {
  events: Event[];
  /**
   * The organisation's events by link name on Sane: where each is on this site, or its page on Sane for
   * one the site does not show. Empty without an organisation.
   */
  links: Record<string, string>;
  /** What the build read for each upcoming one (`ticketState`), so a webhook can tell when a page is out of date. */
  states: Record<string, string>;
}

export const NO_SANE = { links: {}, states: {} } satisfies Omit<SaneContent, 'events'>;

/** Adds what Sane knows to the events (see the top of this file). `raw` are the Sanity documents with the links. */
export async function attachSane(
  events: Event[],
  raw: RawEvent[],
  env: Env,
  {
    fetchImpl = fetch,
    log = console.warn,
    pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: { fetchImpl?: typeof fetch; log?: (msg: string) => void; pause?: (ms: number) => Promise<unknown> } = {},
): Promise<SaneContent> {
  const settings = saneConfig(env);
  const { organization } = settings;
  /** See the top of this file. */
  const required = !!organization && env.CONTEXT === 'production';
  const ask = <T>(read: () => Promise<T>) => (required ? insisting(read, pause) : read());
  const refs = new Map(raw.flatMap((r) => (saneRef(r) ? [[r._id, saneRef(r)!] as const] : [])));

  const linked = new Map<string, { ref: SaneRef; read: ReadEvent }>();
  const listing = organization
    ? readOrganization(organization, settings, (url) => ask(() => readJson(url, fetchImpl))).catch((err: Error) => {
        if (required)
          throw new Error(`[sane] the events of ${organization} could not be read (${err.message}): a production build without them would drop their addresses.`, { cause: err });
        log(`[sane] the events of ${organization} could not be read (${err.message}): only events linked in Sanity get tickets from Sane.`);
        return undefined;
      })
    : undefined;
  const readLinked = events.map(async (ev) => {
    const ref = refs.get(ev.id);
    if (!ref) return;
    try {
      linked.set(ev.id, { ref, read: await ask(() => readEvent(ref, settings, fetchImpl)) });
    } catch (err) {
      log(`[sane] ${ref.organization}/${ref.event} for event "${ev.slug}" could not be read (${(err as Error).message}): the event links to Meetup instead.`);
    }
  });
  // Together, so that a listing that fails first stops the build instead of being nobody's rejection.
  const [list] = await Promise.all([listing, ...readLinked]);
  const claimed = new Set([...linked.values()].filter((l) => l.ref.organization === organization).map((l) => l.ref.event));

  // Each upcoming event of the organisation that no link has read yet.
  const upcoming = (list?.upcoming ?? []).filter((e) => !claimed.has(e.slug));
  const reads = new Map<string, ReadEvent>();
  await Promise.all(
    upcoming.map(async (e) => {
      try {
        const read = await ask(() => readEvent({ organization: organization!, event: e.slug }, settings, fetchImpl));
        if (FORMATS.includes(read.body.event?.kind as EventFormat)) reads.set(e.slug, read);
      } catch (err) {
        // Sane lists it, so its page belongs to this build. An answer that makes no sense is another matter: its address then leads to Sane.
        if (required && err instanceof SaneUnavailable) throw new Error(`[sane] ${organization}/${e.slug} could not be read (${err.message}).`, { cause: err });
        log(`[sane] ${organization}/${e.slug} could not be read (${(err as Error).message}): the site leaves it out.`);
      }
    }),
  );

  // Events without a working link: the organisation's event on the same day in Zurich, when there is exactly one.
  const byDay = new Map<string, string>();
  for (const ev of events) {
    if (linked.has(ev.id) || !ev.startsAt) continue;
    const day = zurichDay(ev.startsAt);
    const same = upcoming.filter((e) => reads.has(e.slug) && !claimed.has(e.slug) && zurichDay(e.startsAt) === day);
    if (same.length > 1) log(`[sane] ${same.length} events of ${organization} are on ${day}: link the right one to "${ev.slug}" in Sanity.`);
    if (same.length !== 1) continue;
    claimed.add(same[0]!.slug);
    byDay.set(ev.id, same[0]!.slug);
  }

  const links: Record<string, string> = {};
  const attached = events.map((ev) => {
    const link = linked.get(ev.id);
    const day = byDay.get(ev.id);
    const own = link ? (link.ref.organization === organization ? link.ref.event : undefined) : day;
    if (own) links[own] = `/events/${ev.slug}`;
    if (link) return followSane({ ...ev, sane: saneEvent(link.read, own) });
    const read = day ? reads.get(day) : undefined;
    return read ? followSane({ ...ev, sane: saneEvent(read, day) }) : ev;
  });

  const taken = new Set(events.map((e) => e.slug));
  const added = upcoming.flatMap((e) => {
    const read = claimed.has(e.slug) ? undefined : reads.get(e.slug);
    if (!read || read.state === 'cancelled') return [];
    // A page of the same name is another date's: the day keeps the two apart.
    const slug = taken.has(e.slug) ? `${e.slug}-${zurichDay(e.startsAt)}` : e.slug;
    const ev = eventFromSane(read, e, slug);
    if (!ev) return [];
    links[e.slug] = `/events/${slug}`;
    return [followSane(ev)];
  });

  // Everything else of the organisation: a past date the site has, else the page on Sane.
  for (const e of [...(list?.upcoming ?? []), ...(list?.past ?? [])]) {
    if (links[e.slug]) continue;
    const day = zurichDay(e.startsAt);
    const here = events.find((ev) => ev.startsAt && zurichDay(ev.startsAt) === day);
    links[e.slug] = here ? `/events/${here.slug}` : `${settings.webUrl}${e.path}`;
    // While it was coming up, its page had the day in its name (`added` above): that address stays.
    if (taken.has(e.slug)) links[`${e.slug}-${day}`] = links[e.slug]!;
  }
  return { events: [...attached, ...added], links, states: Object.fromEntries((list?.upcoming ?? []).map((e) => [e.slug, e.ticketState])) };
}
