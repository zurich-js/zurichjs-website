/**
 * The meetups the sponsorship covers on /partners/account, each with its raffles. The meetups
 * (GET /api/sponsorship/coverage) and the raffles (GET /api/sponsorship/raffles) load on their own:
 * a raffle whose meetup is not in the list, or whose list did not load, is under its own meetup.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Disclosure } from '@zurichjs/design/islands/Disclosure';
import { Loading } from '@zurichjs/design/islands/Loading';
import { Heading } from '@zurichjs/design/islands/Heading';
import { Notice } from '@zurichjs/design/islands/Notice';
import { dividedListClass } from '@zurichjs/design/recipes';
import { zurichDay } from '../../../server/dates.ts';
import { MeetupItem, PROPOSED } from './MeetupItem.tsx';
import { ProposeRaffle } from './ProposeRaffle.tsx';
import { raffleAnchor } from './RaffleItem.tsx';
import { isUnsettled, meetupEntries, useCoverage, waitsForSponsor, type MeetupEntry, type RafflesLoad } from './raffles.ts';
import { ResultNotice, body, hint, useResult } from './shared.tsx';

/** Upcoming meetups shown before "Show all"; `keeps` shows more. */
const SHOWN = 4;

/** Never folded away: something waits for the sponsor, or a raffle they paid for is still on. */
const keeps = (e: MeetupEntry) => e.raffles.some((r) => waitsForSponsor(r) || isUnsettled(r));

/** The raffle a link of ours names: `?raffle=<id>` (the offer email) or `#raffle-<id>`. */
function linkedRaffle(): string | null {
  const hash = /^#raffle-(.+)$/.exec(location.hash)?.[1];
  try {
    return hash ? decodeURIComponent(hash) : new URLSearchParams(location.search).get('raffle');
  } catch {
    return null;
  }
}

/** Opens whatever the raffle is folded into, then moves there. */
function goToRaffle(id: string): void {
  const heading = document.getElementById(raffleAnchor(id));
  if (!heading) return;
  for (let box = heading.closest('details'); box; box = box.parentElement?.closest('details') ?? null) box.open = true;
  heading.focus({ preventScroll: true });
  heading.scrollIntoView();
}

export function Meetups({
  id,
  title,
  raffles,
  contactEmail,
  onSignedOut,
}: {
  /** The id of its heading. */
  id: string;
  title: string;
  /** Null when the board set up no raffles for this sponsorship: then nothing says raffle. */
  raffles: RafflesLoad | null;
  contactEmail: string;
  onSignedOut: () => void;
}) {
  const { coverage, reload } = useCoverage(onSignedOut);
  const [proposing, setProposing] = useState(false);
  const [paidReturn, setPaidReturn] = useState(false);
  const result = useResult();
  const paidRef = useRef<HTMLDivElement>(null);

  const data = raffles?.data ?? null;
  const covered = coverage.kind === 'ready' ? coverage.meetups : [];
  const { current, past } = meetupEntries(covered, data?.raffles ?? [], zurichDay());
  // What was shown once stays where it is, with the result of what was done there.
  const kept = useRef(new Set<string>());
  const first = current.filter((e, i) => i < SHOWN || keeps(e) || kept.current.has(e.eventId));
  const later = current.filter((e) => !first.includes(e));
  // With nothing upcoming, the last meetup is the one they came for.
  const pastFirst = past.filter((e, i) => keeps(e) || (!first.length && i === 0) || kept.current.has(e.eventId));
  const pastRest = past.filter((e) => !pastFirst.includes(e));

  const loaded = !!data;
  const moved = useRef(false);
  useEffect(() => {
    if (!loaded) return;
    const linked = linkedRaffle();
    if (linked === 'paid') {
      setPaidReturn(true);
      const url = new URL(location.href);
      url.searchParams.delete('raffle');
      history.replaceState(history.state, '', url);
    } else if (linked) {
      // Again once the meetups are there, unless the reader went elsewhere in the meantime.
      const at = document.activeElement;
      if (!moved.current || at === document.body || at?.id === raffleAnchor(linked)) goToRaffle(linked);
      moved.current = coverage.kind !== 'loading' || !!document.getElementById(raffleAnchor(linked));
    }
  }, [loaded, coverage.kind]);
  useEffect(() => {
    const go = () => {
      if (location.hash.startsWith('#raffle-')) goToRaffle(linkedRaffle() ?? '');
    };
    window.addEventListener('hashchange', go);
    return () => window.removeEventListener('hashchange', go);
  }, []);
  useEffect(() => {
    if (paidReturn) paidRef.current?.focus();
  }, [paidReturn]);

  useEffect(() => {
    if (coverage.kind === 'loading') return;
    for (const e of [...first, ...pastFirst]) kept.current.add(e.eventId);
  });

  if (coverage.kind === 'none' && !raffles) return null;

  const items = (entries: MeetupEntry[]) => (
    <ul class={dividedListClass}>
      {entries.map((e) => (
        <MeetupItem key={e.eventId} entry={e} raffles={raffles} coverageKnown={coverage.kind === 'ready' || coverage.kind === 'none'} onSignedOut={onSignedOut} />
      ))}
    </ul>
  );
  const proposeAnother = current.some((e) => e.covered?.state === 'upcoming');

  return (
    <section aria-labelledby={id} aria-busy={coverage.kind === 'loading'} class="flex flex-col gap-6">
      <div class="flex flex-col gap-3">
        <Heading id={id} size="subsection" focus class="scroll-mt-header">
          {title}
        </Heading>
        {raffles && <p class={hint}>A raffle is an add-on, paid for apart from your sponsorship: you fund a prize, and ZurichJS runs the entry, the draw and the prize.</p>}
      </div>
      {paidReturn && (
        <Notice
          // Stripe does not say which raffle: each one below says its own state.
          tone="note"
          live
          focusRef={paidRef}
          title="Thank you. Your raffle shows the payment once Stripe confirms it."
        >
          <p class="m-0">This takes a few minutes at most. Until then, do not pay for that raffle again.</p>
          <div>
            <Button variant="secondary" onClick={() => void raffles?.load()}>
              Check again
            </Button>
          </div>
        </Notice>
      )}
      <p role="status" class={`${body} empty:hidden`}>
        {coverage.kind === 'loading' && `Loading your meetups…${coverage.slow ? ' This is taking longer than usual.' : ''}`}
        {coverage.kind === 'ready' &&
          !coverage.meetups.length &&
          (coverage.once
            ? 'The meetups in your plan show here once you have chosen them.'
            : `No meetups are confirmed for your sponsorship yet. We agree each meetup with you, then it shows here. Questions: ${contactEmail}.`)}
      </p>
      {coverage.kind === 'error' && (
        <>
          <Notice tone="danger" live title={coverage.message} />
          <div class="flex flex-col md:items-start">
            <Button
              variant="secondary"
              onClick={() => {
                document.getElementById(id)?.focus();
                reload();
              }}
            >
              Try again
            </Button>
          </div>
        </>
      )}
      {coverage.kind === 'ready' && coverage.meetups.length > 0 && !coverage.checked && (
        <p class={hint}>We couldn’t check the latest news for these meetups. Dates are as we last saved them.</p>
      )}
      {raffles && !data && !raffles.error && <Loading size="compact">Loading your raffles…</Loading>}
      {raffles?.error && (
        <>
          <Notice tone="danger" live title={raffles.error} />
          <div class="flex flex-col md:items-start">
            <Button
              variant="secondary"
              onClick={() => {
                document.getElementById(id)?.focus();
                void raffles.load();
              }}
            >
              Load the raffles again
            </Button>
          </div>
        </>
      )}
      {[...first, ...pastFirst].length > 0 && items([...first, ...pastFirst])}
      {later.length > 0 && (
        <Disclosure label={`Show later meetups (${later.length})`}>
          <div class="pt-4">{items(later)}</div>
        </Disclosure>
      )}
      {pastRest.length > 0 && (
        <Disclosure label={`Show past meetups (${pastRest.length})`}>
          <div class="pt-4">{items(pastRest)}</div>
        </Disclosure>
      )}
      <ResultNotice result={result} />
      {data &&
        (!data.eligible ? (
          <p class={hint}>
            {data.reason} Questions: {contactEmail}.
          </p>
        ) : proposing ? (
          <ProposeRaffle
            onSignedOut={onSignedOut}
            onCancel={() => {
              setProposing(false);
              requestAnimationFrame(() => document.getElementById('propose-raffle')?.focus());
            }}
            onDone={() => {
              setProposing(false);
              result.set({ tone: 'success', text: PROPOSED });
              void raffles?.load();
            }}
          />
        ) : (
          <div class="flex flex-col md:items-start">
            <Button
              id="propose-raffle"
              variant="secondary"
              onClick={() => {
                result.set(null);
                setProposing(true);
              }}
            >
              {proposeAnother ? 'Propose for another meetup' : 'Propose a raffle'}
              {proposeAnother && <span class="sr-only"> (a raffle)</span>}
            </Button>
          </div>
        ))}
    </section>
  );
}
