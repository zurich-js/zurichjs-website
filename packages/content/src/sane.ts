/**
 * Events and tickets on Sane, read at build time (docs/domains/events/overview.md).
 *
 * An event is on Sane by its link in Sanity (`events.sane`). When the site has an organisation of
 * its own there (`SANE_ORGANIZATION`), an event without a link that works is matched by its
 * calendar day in Zurich instead, tickets for that organisation's events are taken on this site
 * (`sane.onSite`), and its upcoming events that Sanity does not have are listed too. Conferences are
 * not: they have a site of their own.
 *
 * Any failure (network, timeout, 404 for a draft, an unexpected answer) logs one line and leaves
 * `sane` unset: the event then hands off to Meetup. A Sane problem never fails the build.
 */
import { inferKind, ticketState, zurichDay, type AgendaItem, type Event, type EventFormat, type SaneEvent, type SaneOnSite, type SaneRegistrationState } from '@zurichjs/events';
import { parseAddress, type RawEvent } from './map.ts';
import { saneConfig, type SaneSettings } from './sane-settings.ts';

type Env = Record<string, string | undefined>;

const STATES: SaneRegistrationState[] = ['open', 'not_open_yet', 'sold_out', 'closed', 'ended', 'cancelled'];
const FORMATS: EventFormat[] = ['meetup', 'workshop', 'hackathon'];
const TIMEOUT_MS = 8_000;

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
  sellsPaidTickets?: boolean;
  ticketTypes?: { priceAmountMinor?: string; priceCurrency?: string | null; availability?: string }[];
}

interface ReadEvent {
  body: PublicEvent;
  url: string;
  state: SaneRegistrationState;
}

async function readJson(url: string, fetchImpl: typeof fetch): Promise<unknown> {
  const res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Reads one event from Sane's public API. Throws on anything but a well-formed answer. */
async function readEvent(ref: SaneRef, { apiUrl, webUrl }: SaneSettings, fetchImpl: typeof fetch): Promise<ReadEvent> {
  const body = (await readJson(`${apiUrl}/v1/public/events/${encodeURIComponent(ref.organization)}/${encodeURIComponent(ref.event)}`, fetchImpl)) as PublicEvent | null;
  const path = body?.event?.path;
  const state = body?.registration?.state;
  if (!body || typeof path !== 'string' || !path.startsWith('/')) throw new Error('no event.path in the answer');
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

const isListed = (e: Partial<ListedEvent> | null): e is ListedEvent =>
  typeof e?.slug === 'string' && typeof e.path === 'string' && typeof e.startsAt === 'string' && !Number.isNaN(Date.parse(e.startsAt));

/** The organisation's published events: every upcoming one and the latest past ones. */
async function readOrganization(organization: string, { apiUrl }: SaneSettings, fetchImpl: typeof fetch): Promise<Listing> {
  const body = (await readJson(`${apiUrl}/v1/public/organizations/${encodeURIComponent(organization)}`, fetchImpl)) as { upcoming?: unknown; past?: unknown } | null;
  if (!Array.isArray(body?.upcoming)) throw new Error('no upcoming events in the answer');
  return { upcoming: body.upcoming.filter(isListed), past: Array.isArray(body.past) ? body.past.filter(isListed) : [] };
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
  return { url: read.url, state, ...(onSite ? { onSite: { event: onSite, ...(price ? { price } : {}) } } : {}) };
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
  { fetchImpl = fetch, log = console.warn }: { fetchImpl?: typeof fetch; log?: (msg: string) => void } = {},
): Promise<SaneContent> {
  const settings = saneConfig(env);
  const { organization } = settings;
  const refs = new Map(raw.flatMap((r) => (saneRef(r) ? [[r._id, saneRef(r)!] as const] : [])));

  const linked = new Map<string, { ref: SaneRef; read: ReadEvent }>();
  const listing = organization
    ? readOrganization(organization, settings, fetchImpl).catch((err: Error) => {
        log(`[sane] the events of ${organization} could not be read (${err.message}): only events linked in Sanity get tickets from Sane.`);
        return undefined;
      })
    : undefined;
  await Promise.all(
    events.map(async (ev) => {
      const ref = refs.get(ev.id);
      if (!ref) return;
      try {
        linked.set(ev.id, { ref, read: await readEvent(ref, settings, fetchImpl) });
      } catch (err) {
        log(`[sane] ${ref.organization}/${ref.event} for event "${ev.slug}" could not be read (${(err as Error).message}): the event links to Meetup instead.`);
      }
    }),
  );
  const list = await listing;
  const claimed = new Set([...linked.values()].filter((l) => l.ref.organization === organization).map((l) => l.ref.event));

  // Each upcoming event of the organisation that no link has read yet.
  const upcoming = (list?.upcoming ?? []).filter((e) => !claimed.has(e.slug));
  const reads = new Map<string, ReadEvent>();
  await Promise.all(
    upcoming.map(async (e) => {
      try {
        const read = await readEvent({ organization: organization!, event: e.slug }, settings, fetchImpl);
        if (FORMATS.includes(read.body.event?.kind as EventFormat)) reads.set(e.slug, read);
      } catch (err) {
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
  }
  return { events: [...attached, ...added], links, states: Object.fromEntries((list?.upcoming ?? []).map((e) => [e.slug, e.ticketState])) };
}
