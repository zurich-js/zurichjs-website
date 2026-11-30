/** How they pay, the fee, the card and receipts, and the billing details. */
import type { ComponentChildren } from 'preact';
import { Button } from '@zurichjs/design/islands/Button';
import { Heading } from '@zurichjs/design/islands/Heading';
import { cardClass } from '@zurichjs/design/recipes';
import { longDate } from '../../../server/dates.ts';
import type { SponsorView } from '../../../server/sponsor.ts';
import { Fees } from './Fees.tsx';
import { Group } from './layout.tsx';
import { Actions, PortalButton, Rows, hint } from './shared.tsx';
import { SECTION, canAddCard, type AccountStatus } from './status.ts';
import type { Ctx } from './types.ts';

export function Payments({
  ctx,
  s,
  status,
  cardOpen,
  onCard,
  cardForm,
  children,
}: {
  ctx: Ctx;
  s: SponsorView;
  /** What the top of the page offers is not offered here again. */
  status: AccountStatus;
  cardOpen: boolean;
  onCard: () => void;
  cardForm: ComponentChildren;
  /** The billing details. */
  children?: ComponentChildren;
}) {
  const { fees } = ctx.me;
  const recurring = s.cycle !== 'once';
  const each = fees?.inForce?.feeChoice === 'pass_through' ? `${fees.inForce.total} ${fees.inForce.per}` : s.feeLabel;
  const rows: [string, ComponentChildren][] = [['How you pay', s.paymentLabel]];
  if (recurring && s.status !== 'ended') rows.push(['What you pay', each]);
  if (recurring && s.paidThrough) rows.push(['Paid through', longDate(s.paidThrough)]);
  return (
    <Group id={SECTION.payments} title="Payments">
      <div class={cardClass('outline', 'lg')}>
        <Rows rows={rows} />
        {canAddCard(s) && status.action?.kind !== 'card' && (
          <Actions>
            <Button variant="secondary" onClick={onCard} aria-expanded={cardOpen} aria-controls="panel-card">
              Add a card
            </Button>
          </Actions>
        )}
        {s.hasStripeCustomer && (
          <div class="flex flex-col gap-3">
            <Heading as="h3" size="card">
              Card and receipts
            </Heading>
            {status.action?.kind === 'portal' ? (
              <p class={hint}>Use the button at the top of this page. Your receipts are there too.</p>
            ) : (
              <>
                <p class={hint}>Change your card or download receipts. This opens our payment provider Stripe.</p>
                <Actions>
                  <PortalButton ctx={ctx} />
                </Actions>
              </>
            )}
          </div>
        )}
      </div>
      {cardOpen && canAddCard(s) && (
        <div id="panel-card" class={cardClass('outline', 'lg')}>
          {cardForm}
        </div>
      )}
      {recurring && fees && <Fees fees={fees} onSignedOut={ctx.onSignedOut} onChanged={() => void ctx.reload()} />}
      {children}
    </Group>
  );
}
