/** The meetups a sponsorship covers and its raffles, as /partners/account loads them: each on its own, so one that fails never hides the other. */
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { SLOW_AFTER_MS } from '@zurichjs/design/islands/Loading';
import { longDate } from '../../../server/dates.ts';
import type { CoveredMeetup } from '../../../server/sponsor-coverage.ts';
import type { RaffleView } from '../../../server/raffle.ts';
import { api, post } from '../admin-api.ts';

export type SponsorRaffle = RaffleView & {
  deletionTasks: { shareId: string; entryId: string; consentId: string; acknowledged: boolean }[];
  shares: { id: string; expiresAt: string; count: number }[];
};
export interface RaffleData {
  raffles: SponsorRaffle[];
  eligible: boolean;
  reason: string | null;
  terms: { open: boolean; version?: string; url?: string };
}

export type Res<T> = { ok: true; data: T } | { ok: false; error: string; field?: string };

export async function call<T>(path: string, body: unknown, onSignedOut: () => void): Promise<Res<T> | null> {
  const { status, body: data } = body === undefined ? await api<T>(path) : await post<T>(path, body);
  if (status === 401) {
    onSignedOut();
    return null;
  }
  if (status !== 200 || !data.ok) return { ok: false, error: data.error ?? 'We couldn’t load the raffle details.', field: data.field };
  return { ok: true, data };
}

/** `data` stays while it loads again; `error` is about the last load. */
export interface RafflesLoad {
  data: RaffleData | null;
  error: string;
  load: () => Promise<void>;
}

export function useRaffles(shown: boolean, onSignedOut: () => void): RafflesLoad {
  const [data, setData] = useState<RaffleData | null>(null);
  const [error, setError] = useState('');
  const signedOut = useRef(onSignedOut);
  signedOut.current = onSignedOut;
  const revision = useRef({ value: 0 });
  const load = useCallback(async () => {
    const at = ++revision.current.value;
    setError('');
    const r = await call<RaffleData>('/api/sponsorship/raffles', undefined, () => signedOut.current());
    if (at !== revision.current.value || !r) return;
    if (!r.ok) return setError(r.error);
    setData(r.data);
  }, []);
  useEffect(() => {
    if (!shown) return;
    const request = revision.current;
    void load();
    return () => {
      request.value++;
    };
  }, [shown, load]);
  return { data, error, load };
}

/** The meetup's raffles by name, for when the raffles themselves do not load. */
type Covered = CoveredMeetup & { raffles?: { id: string; prize: string }[] };
export type CoverageLoad =
  | { kind: 'loading'; slow?: boolean }
  | { kind: 'none' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; once: boolean; meetups: Covered[]; checked: boolean };

export function useCoverage(onSignedOut: () => void): { coverage: CoverageLoad; reload: () => void } {
  const [coverage, setCoverage] = useState<CoverageLoad>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const signedOut = useRef(onSignedOut);
  signedOut.current = onSignedOut;
  useEffect(() => {
    let current = true;
    setCoverage({ kind: 'loading' });
    const slow = window.setTimeout(() => setCoverage((c) => (c.kind === 'loading' ? { ...c, slow: true } : c)), SLOW_AFTER_MS);
    void api<{ once?: boolean; meetups?: Covered[]; checked?: boolean }>('/api/sponsorship/coverage').then(({ status, body }) => {
      if (!current) return;
      if (status === 401) return signedOut.current();
      if (status === 404) return setCoverage({ kind: 'none' });
      if (status !== 200 || !body.ok) return setCoverage({ kind: 'error', message: body.error ?? 'We couldn’t load your meetups. Check your connection and try again.' });
      setCoverage({ kind: 'ready', once: body.once === true, meetups: body.meetups ?? [], checked: body.checked !== false });
    });
    return () => {
      current = false;
      window.clearTimeout(slow);
    };
  }, [attempt]);
  return { coverage, reload: () => setAttempt((n) => n + 1) };
}

/** Something on this raffle waits for the sponsor. */
export const waitsForSponsor = (r: SponsorRaffle) => r.next !== null || r.deletionTasks.some((t) => !t.acknowledged);

/** Money or a prize is in and the raffle has not come to its end, a refund is being decided, or contacts are shared for a limited time. */
export const isUnsettled = (r: SponsorRaffle) => r.funding === 'refund_pending' || r.shares.length > 0 || (['paid', 'in_kind'].includes(r.funding) && r.stage !== 'fulfilled');

/** Declined or cancelled before any money, with nothing owed: kept, but out of the way. */
export const isOver = (r: SponsorRaffle) => (r.stage === 'declined' || r.stage === 'cancelled') && r.funding === 'unpaid' && !r.shares.length && !waitsForSponsor(r);

/** One meetup of the list: covered, or only known through a raffle (its sponsorship lists it no more, or the meetups did not load). */
export interface MeetupEntry {
  eventId: string;
  title: string;
  date: string;
  dateLabel: string;
  covered: Covered | null;
  raffles: SponsorRaffle[];
}

/** Upcoming ones first to last, then past ones, newest first. Every raffle is in exactly one meetup. */
export function meetupEntries(covered: Covered[], raffles: SponsorRaffle[], today: string): { current: MeetupEntry[]; past: MeetupEntry[] } {
  const entries = new Map<string, MeetupEntry>();
  for (const m of covered) entries.set(m.eventId, { eventId: m.eventId, title: m.title, date: m.date, dateLabel: longDate(m.date), covered: m, raffles: [] });
  for (const r of raffles) {
    const entry = entries.get(r.eventId) ?? { eventId: r.eventId, title: r.eventTitle, date: r.eventDate, dateLabel: r.eventDateLabel, covered: null, raffles: [] };
    entry.raffles.push(r);
    entries.set(r.eventId, entry);
  }
  const isPast = (e: MeetupEntry) => e.date < today || e.covered?.state === 'past' || (!e.covered && e.raffles.every(isOver));
  const all = [...entries.values()];
  return {
    current: all.filter((e) => !isPast(e)).sort((a, b) => a.date.localeCompare(b.date)),
    past: all.filter(isPast).sort((a, b) => b.date.localeCompare(a.date)),
  };
}
