import { feedbackAvailability, itemMinutes, talkAnchor, talkFormatLine, untimedNote, type Event, type EventState, type ProgrammeMoment } from '@zurichjs/events';
import { RichText } from '../../RichText.tsx';
import { submitRating } from '~/lib/rating';
import { useEffect, useState } from 'preact/hooks';
import { cardClass, cx, monogramClass, motion, noticeClass } from '@zurichjs/design/recipes';
import type { ComponentChildren } from 'preact';
import { Button } from '@zurichjs/design/islands/Button';
import { RatingSheet, type RateTarget } from '@zurichjs/design/islands/RatingSheet';
import { useEventState } from '../useEventState.ts';
import { Check } from '@zurichjs/design/islands/Check';
import { feedbackRequested } from './feedbackMode.ts';

interface Fact {
  label: string;
  value: ComponentChildren;
  hideLabel?: boolean;
  strong?: boolean;
}

/** The Preact twin of Facts.astro: "Label: value · Label: value" as a description list, each dot glued to the item before it. */
function Facts({ items }: { items: Fact[] }) {
  return (
    <dl class="m-0 text-compact text-pretty tabular-nums">
      {items.map((f, i) => (
        <div key={f.label} class="inline">
          {f.hideLabel ? <dt class="sr-only">{f.label}</dt> : <dt class="inline font-bold">{f.label}: </dt>}
          <dd class={cx('inline m-0', f.strong ? 'font-bold' : 'text-ink-2')}>{f.value}</dd>
          {i < items.length - 1 && (
            <span aria-hidden="true" class="text-grey-mid">
              {'\u00a0· '}
            </span>
          )}
        </div>
      ))}
    </dl>
  );
}

export interface ProgrammeSpeaker {
  id: string;
  name: string;
  role: string;
  initials: string;
  /** Square avatar URL when the speaker has a photo. */
  avatar?: string;
}

/**
 * The whole evening in running order: doors, welcome, every talk with its
 * own time, breaks and networking. Server-rendered in full for search
 * engines. Each talk has a stable #talk-… anchor.
 *
 * Times come only from the agenda. Without them the talks are listed in
 * order under one note, with no per-talk placeholder.
 *
 * Ratings: one per speaker per talk (a talk with two speakers gets two),
 * offered during the 48-hour feedback window, and afterwards when the page
 * is opened with the legacy `?feedback=true` link. Before the start the
 * link opens nothing here: FeedbackGate explains when feedback opens. A
 * draft preview build (`preview`) opens the ratings early for organisers.
 */
export default function Programme({
  ev,
  initial,
  speakers,
  summaries = {},
  heading = 'Programme',
  preview = false,
}: {
  ev: Event;
  initial: EventState;
  speakers: ProgrammeSpeaker[];
  /** Recap summaries by talk title, shown under each talk after the event. */
  summaries?: Record<string, string>;
  heading?: string;
  /** Draft preview build: `?feedback=true` opens the ratings on any date, so organisers can check them. */
  preview?: boolean;
}) {
  const state = useEventState(ev, initial);
  const [requested, setRequested] = useState(false);
  useEffect(() => setRequested(feedbackRequested(location)), []);
  const forced = requested && (preview || feedbackAvailability(ev, state).open);
  useEffect(() => {
    if (forced) requestAnimationFrame(() => document.getElementById('programme')?.scrollIntoView());
  }, [forced]);
  // A rating is saved on the event's document in Sanity, which an event that is only on Sane does not have.
  const rating = !ev.onlyOnSane && (state === 'live' || forced);
  const [rated, setRated] = useState<Record<string, number>>({});
  const [target, setTarget] = useState<RateTarget | null>(null);
  const byId = new Map(speakers.map((s) => [s.id, s]));

  const targets: RateTarget[] = ev.agenda.flatMap((a) => {
    if (!a.talk) return [];
    const talkId = a.talk.id;
    const ids = a.talk.speakerIds.length ? a.talk.speakerIds : [''];
    return ids.map((sid) => ({
      key: `${talkId ?? a.title}:${sid}`,
      title: a.talk!.title,
      sub: [byId.get(sid)?.name, a.time].filter(Boolean).join(' · '),
      talkId,
      speakerId: sid || undefined,
    }));
  });
  const pending = targets.filter((t) => !rated[t.key] && t.key !== target?.key);
  const moment: ProgrammeMoment = state === 'past' ? 'past' : state === 'live' ? 'now' : 'future';
  const note = untimedNote(ev, moment);
  // Without any time the programme is a plain ordered list: no empty time column.
  const minutes = itemMinutes(ev.agenda);

  return (
    <section id="programme" aria-labelledby="h-programme" class="flex flex-col gap-6 scroll-mt-6">
      <div class="flex flex-col gap-1.5">
        <h2 id="h-programme" class="m-0 text-subsection font-bold">
          {heading}
        </h2>
        {note && <p class="m-0 text-compact text-ink-2">{note}</p>}
      </div>
      {forced && state !== 'live' && (
        <div id="feedback" class={noticeClass('note', 'scroll-mt-6')}>
          <div class="flex flex-col gap-1.5 min-w-0">
            <h3 class="m-0 font-bold text-card-title">Feedback for {ev.title}</h3>
            <p class="m-0 text-compact">
              Rate each talk below. Each speaker reads the ratings and comments for their own talk, and the organisers read everything. Nothing is published.
            </p>
            <a href={`/feedback?event=${ev.slug}`} class="self-start font-bold underline text-compact">
              Tell us about the evening as a whole
            </a>
          </div>
        </div>
      )}
      <ol class="m-0 p-0 list-none flex flex-col gap-3">
        {ev.agenda.map((a, i) => {
          const anchor = a.talk ? talkAnchor(a.talk) : undefined;
          const summary = a.talk ? summaries[a.talk.title] : undefined;
          const mins = minutes[i];
          return (
            <li key={i} id={anchor} class="scroll-mt-24">
              {/* Talks are outline cards; doors, breaks and the rest are plain rows with the same padding, so every title lines up. Nothing sits above a title. */}
              <div class={cardClass(a.talk ? 'outline' : 'plain', 'md')}>
                <h3 class={cx('m-0 font-bold text-pretty', a.talk ? 'text-card-title' : 'text-body')}>
                  {anchor ? (
                    <a href={`#${anchor}`} class="no-underline hover:underline">
                      {a.title}
                    </a>
                  ) : (
                    a.title
                  )}
                </h3>
                {(() => {
                  // The facts row under the title (docs/systems/design-system/components.md, Cards): the time first and bold
                  // (its label read by screen readers only), then the format and level. The speakers follow the description.
                  const items: Fact[] = [
                    ...(a.time ? [{ label: 'Time', value: <time>{a.time}</time>, hideLabel: true, strong: true }] : []),
                    ...(a.talk
                      ? [
                          ...(talkFormatLine(a.talk) ? [{ label: 'Format', value: talkFormatLine(a.talk) }] : []),
                          ...(a.talk.level ? [{ label: 'Level', value: a.talk.level }] : []),
                          { label: 'Language', value: a.talk.language ?? 'English' },
                        ]
                      : mins
                        ? [{ label: 'Length', value: `${mins} min` }]
                        : []),
                  ];
                  return items.length ? <Facts items={items} /> : null;
                })()}
                {a.talk && (
                  <div class="flex flex-col gap-4">
                    {summary && <p class="m-0 text-body max-w-form">{summary}</p>}
                    <RichText text={a.talk.description} clampLines={5} class="text-body text-ink-2 max-w-form" />
                    {/* The talk first, then who gives it (Bogdan's review, 12th November 2026). */}
                    <ul class="m-0 p-0 list-none flex flex-wrap gap-x-8 gap-y-3" aria-label={a.talk.speakerIds.length > 1 ? 'Speakers' : 'Speaker'}>
                      {a.talk.speakerIds.map((id) => {
                        const sp = byId.get(id);
                        if (!sp) return null;
                        return (
                          <li key={id}>
                            <a href={`/speakers/${id}`} class="group/sp no-underline text-black flex items-center gap-3">
                              {sp.avatar ? (
                                <img src={sp.avatar} alt="" width={48} height={48} loading="lazy" decoding="async" class="size-12 flex-none rounded-full object-cover bg-grey" />
                              ) : (
                                <span aria-hidden="true" class={monogramClass('grey', 'avatar', 'size-12 flex-none')}>
                                  {sp.initials}
                                </span>
                              )}
                              <span class="flex flex-col min-w-0">
                                <span class="text-body font-bold group-hover/sp:underline">{sp.name}</span>
                                {sp.role && <span class="text-compact text-ink-2">{sp.role}</span>}
                              </span>
                            </a>
                          </li>
                        );
                      })}
                    </ul>
                    {a.talk.slidesUrl && (
                      <a href={a.talk.slidesUrl} class="self-start text-compact font-bold underline" target="_blank" rel="noopener">
                        Slides (opens in a new tab)
                      </a>
                    )}
                    {rating && (
                      // Appears when feedback opens (the clock or ?feedback=true): fades in.
                      <div class={cx(motion.enter, 'flex flex-wrap gap-2 mt-1')}>
                        {targets
                          .filter((t) => t.talkId === a.talk!.id && t.title === a.talk!.title)
                          .map((t) => {
                            const who = t.speakerId ? byId.get(t.speakerId)?.name : undefined;
                            const many = a.talk!.speakerIds.length > 1;
                            return (
                              <Button key={t.key} variant={rated[t.key] ? 'secondary' : 'primary'} onClick={() => setTarget(t)}>
                                {rated[t.key] ? (
                                  <>
                                    Rated{many && who ? ` ${who}` : ''} <Check /> · change
                                  </>
                                ) : many && who ? (
                                  `Rate ${who}`
                                ) : (
                                  'Rate this talk'
                                )}
                              </Button>
                            );
                          })}
                      </div>
                    )}
                  </div>
                )}
                {a.note && <p class="m-0 text-body text-ink-2">{a.note}</p>}
              </div>
            </li>
          );
        })}
      </ol>
      <RatingSheet
        onSubmit={submitRating}
        eventId={ev.id}
        target={target}
        pending={pending}
        onRated={(k, n) => setRated((r) => ({ ...r, [k]: n }))}
        onNext={setTarget}
        onClose={() => setTarget(null)}
      />
    </section>
  );
}
