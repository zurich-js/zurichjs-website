/** One meetup on /partners/account: when it is and where its page is, its raffles, and the proposal of one more. */
import { useState } from 'preact/hooks';
import { ArrowLink } from '@zurichjs/design/islands/ArrowLink';
import { Button } from '@zurichjs/design/islands/Button';
import { Disclosure } from '@zurichjs/design/islands/Disclosure';
import { Heading } from '@zurichjs/design/islands/Heading';
import { Tag } from '@zurichjs/design/islands/Tag';
import type { TagTone } from '@zurichjs/design/recipes';
import type { CoveredState } from '../../../server/sponsor-coverage.ts';
import { ProposeRaffle } from './ProposeRaffle.tsx';
import { RaffleItem } from './RaffleItem.tsx';
import { isOver, type MeetupEntry, type RafflesLoad, type SponsorRaffle } from './raffles.ts';
import { ResultNotice, hint, useResult } from './shared.tsx';

const STATE: Record<CoveredState, { label: string; tone: TagTone }> = {
  upcoming: { label: 'Upcoming', tone: 'black' },
  past: { label: 'Happened', tone: 'grey' },
  cancelled: { label: 'Cancelled', tone: 'grey' },
  moved: { label: 'Postponed', tone: 'grey' },
  unknown: { label: 'No longer listed', tone: 'grey' },
};

const list = 'm-0 flex list-none flex-col gap-3 p-0';

export function MeetupItem({
  entry: e,
  raffles,
  coverageKnown,
  onSignedOut,
}: {
  entry: MeetupEntry;
  /** Null when this sponsorship has no raffles. */
  raffles: RafflesLoad | null;
  /** The covered meetups loaded: without them, nothing is said about a meetup that is not one of them. */
  coverageKnown: boolean;
  onSignedOut: () => void;
}) {
  const [proposing, setProposing] = useState(false);
  const result = useResult();
  const proposeId = `propose-${e.eventId}`;
  const state = e.covered && STATE[e.covered.state];
  const items = (all: SponsorRaffle[]) =>
    all.map((r) => (
      <RaffleItem
        key={`${r.id}:${r.quote?.id}:${r.termsVersion}`}
        r={r}
        terms={raffles!.data!.terms}
        onSignedOut={onSignedOut}
        onChanged={(text) => {
          result.set({ tone: 'success', text });
          void raffles!.load();
        }}
      />
    ));
  const over = e.raffles.filter(isOver);
  const shown = e.raffles.filter((r) => !isOver(r));
  /** Their names, when the raffles themselves did not load. */
  const names = raffles?.error && !raffles.data ? (e.covered?.raffles ?? []) : [];
  const canPropose = !!raffles?.data?.eligible && e.covered?.state === 'upcoming';

  return (
    <li class="flex flex-col gap-5">
      <div class="flex flex-col items-start gap-3 md:flex-row md:items-center md:justify-between md:gap-6">
        <div class="flex min-w-0 flex-col items-start gap-1.5">
          <Heading as="h3" size="card" class="wrap-anywhere">
            {e.title}
          </Heading>
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span class="text-compact text-ink-2">{e.dateLabel}</span>
            {state && <Tag tone={state.tone}>{state.label}</Tag>}
          </div>
          {!e.covered && coverageKnown && <p class={hint}>Your sponsorship does not list this meetup. Your raffle stays here.</p>}
        </div>
        {e.covered?.url && (
          <div class="flex-none">
            <ArrowLink href={e.covered.url}>
              View event
              <span class="sr-only"> {e.title}</span>
            </ArrowLink>
          </div>
        )}
      </div>
      {shown.length > 0 && (
        <ul aria-label={`Raffles at ${e.title}`} class={list}>
          {items(shown)}
        </ul>
      )}
      {names.length > 0 && (
        <ul aria-label={`Raffles at ${e.title}`} class={list}>
          {names.map((r) => (
            <li key={r.id} class="text-compact wrap-anywhere">
              Raffle: {r.prize}
            </li>
          ))}
        </ul>
      )}
      {over.length > 0 && (
        <Disclosure
          label={
            <>
              Raffles that did not go ahead ({over.length})<span class="sr-only"> at {e.title}</span>
            </>
          }
        >
          <ul aria-label={`Raffles at ${e.title} that did not go ahead`} class={`${list} pt-2`}>
            {items(over)}
          </ul>
        </Disclosure>
      )}
      <ResultNotice result={result} />
      {canPropose &&
        (proposing && e.covered ? (
          <ProposeRaffle
            meetup={{ id: e.eventId, title: e.title, date: e.date }}
            onSignedOut={onSignedOut}
            onCancel={() => {
              setProposing(false);
              requestAnimationFrame(() => document.getElementById(proposeId)?.focus());
            }}
            onDone={() => {
              setProposing(false);
              result.set({ tone: 'success', text: PROPOSED });
              void raffles!.load();
            }}
          />
        ) : (
          <div class="flex flex-col md:items-start">
            <Button
              id={proposeId}
              variant="secondary"
              onClick={() => {
                result.set(null);
                setProposing(true);
              }}
            >
              Propose a raffle<span class="sr-only"> for {e.title}</span>
            </Button>
          </div>
        ))}
    </li>
  );
}

export const PROPOSED = 'Thank you. We look at your proposal and send you an offer.';
