/** The plan: what they sponsor, what it costs and what it includes, and the choices about it. */
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Disclosure } from '@zurichjs/design/islands/Disclosure';
import { cardClass } from '@zurichjs/design/recipes';
import { renewalReference } from '@zurichjs/sponsorship';
import { longDate } from '../../../server/dates.ts';
import type { SponsorView } from '../../../server/sponsor.ts';
import { TextButton } from '../forms/shared.tsx';
import { Group } from './layout.tsx';
import { Actions, ResultNotice, Rows, call, useResult, type Message } from './shared.tsx';
import { SECTION, canChange, planName } from './status.ts';
import type { Ctx } from './types.ts';

export function Overview({
  ctx,
  s,
  linkOpen,
  changeForm,
}: {
  ctx: Ctx;
  s: SponsorView;
  /** A change is open for review above: the plan here is the current one. */
  linkOpen: boolean;
  changeForm: (onDone: (message: Message) => void, onCancel: () => void) => ComponentChildren;
}) {
  const [changing, setChanging] = useState(false);
  const [keeping, setKeeping] = useState(false);
  const result = useResult();
  const pending = canChange(s) ? (ctx.me.pendingChange ?? null) : null;
  const canOpenChange = canChange(s) && !linkOpen;

  const keepPlan = async () => {
    if (!pending) return;
    setKeeping(true);
    result.set(null);
    const r = await call('/api/sponsorship/plan', { json: { tier: s.tier, cycle: s.cycle, replaces: renewalReference(pending) } }, ctx);
    setKeeping(false);
    if (!r) return;
    if (!r.ok) return result.set({ tone: 'danger', text: r.error });
    result.set({ tone: 'success', text: `Done. You stay on ${planName(s.tier, s.cycle)}. The scheduled change is cancelled.` });
    await ctx.reload();
  };

  const rows: [string, ComponentChildren][] = [
    ['Company', s.companyName],
    [linkOpen ? 'Current plan' : 'Plan', s.tierName],
    [linkOpen ? 'Current price' : 'Price', s.feeLabel],
    ['How often you pay', s.cycle === 'once' ? 'One-time' : s.cycleLabel],
  ];
  const [only] = s.meetups;
  if (s.cycle === 'once' && only)
    rows.push(
      s.meetups.length === 1
        ? ['Meetup', `${only.title}, ${longDate(only.date)}`]
        : [
            'Meetups',
            <ul key="meetups" class="m-0 flex list-none flex-col gap-1 p-0 text-compact font-normal">
              {s.meetups.map((m) => (
                <li key={m.eventId}>
                  {m.title}, {longDate(m.date)}
                </li>
              ))}
            </ul>,
          ],
    );
  if (s.startedAt) rows.push(['Sponsor since', longDate(s.startedAt)]);
  if (canChange(s) && ctx.me.pendingChangeUnknown) rows.push(['Next renewal', 'We couldn’t check for a change waiting for your renewal. Reload the page to see it.']);
  if (pending)
    rows.push([
      `From ${longDate(pending.from)}`,
      <span key="pending" class="flex flex-col items-start gap-1">
        {planName(pending.tier, pending.cycle)}
        <span class="flex min-h-chip items-center">
          <TextButton disabled={keeping} onClick={() => void keepPlan()}>
            {keeping ? 'Keeping…' : 'Keep current plan'}
          </TextButton>
        </span>
      </span>,
    ]);

  return (
    <Group id={SECTION.overview} title="Overview">
      <div class={cardClass('filled', 'lg')}>
        <Rows rows={rows} />
        {s.status !== 'ended' && s.benefits.length > 0 && (
          <Disclosure label={`What is included (${s.benefits.length})`}>
            <ul class="m-0 grid list-disc grid-cols-1 gap-x-8 gap-y-1 pl-5 text-compact text-ink-2 md:grid-cols-2">
              {s.benefits.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </Disclosure>
        )}
        {canOpenChange && (
          <Actions>
            <Button
              variant="secondary"
              onClick={() => {
                result.set(null);
                setChanging(!changing);
              }}
              aria-expanded={changing}
              aria-controls="panel-change"
            >
              Change your plan
            </Button>
          </Actions>
        )}
      </div>
      <ResultNotice result={result} />
      {changing && canChange(s) && (
        <div id="panel-change" class={cardClass('outline', 'lg')}>
          {changeForm(
            (message) => {
              setChanging(false);
              result.set(message);
              void ctx.reload();
            },
            () => setChanging(false),
          )}
        </div>
      )}
    </Group>
  );
}
