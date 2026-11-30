/** The status of a sponsorship with its one action wired up (status.ts decides both). */
import { useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Notice } from '@zurichjs/design/islands/Notice';
import { StatusBanner } from '@zurichjs/design/islands/StatusBanner';
import { statusButton } from '@zurichjs/design/recipes';
import { ResultNotice, call, usePortal, useResult } from './shared.tsx';
import { SECTION, type AccountStatus as Status } from './status.ts';
import type { Ctx } from './types.ts';

export function AccountStatus({ ctx, status, onRestart, onCard }: { ctx: Ctx; status: Status; onRestart: () => void; onCard: () => void }) {
  const portal = usePortal(ctx);
  const [keeping, setKeeping] = useState(false);
  const result = useResult();

  const keep = async () => {
    setKeeping(true);
    result.set(null);
    const r = await call('/api/sponsorship/end/undo', { json: {} }, ctx);
    setKeeping(false);
    if (!r) return;
    if (!r.ok) return result.set({ tone: 'danger', text: r.error });
    result.set({ tone: 'success', text: 'Done. Your sponsorship continues as before, and it renews as usual.' });
    await ctx.reload();
  };

  const a = status.action;
  const look = statusButton(status.tone);
  return (
    <>
      <StatusBanner tone={status.tone} title={status.title} text={status.text} live={status.row === 'checkout-cancelled' || status.row === 'card-cancelled'}>
        {a?.kind === 'pay' && (
          <Button {...look} href={a.href} external={false}>
            {a.label}
          </Button>
        )}
        {a?.kind === 'jump' && (
          <Button
            {...look}
            href={`#${a.to}`}
            onClick={() => {
              if (a.to === SECTION.logo) document.querySelector<HTMLDetailsElement>('#logo-upload')?.setAttribute('open', '');
            }}
          >
            {a.label}
          </Button>
        )}
        {a?.kind === 'email' && (
          <Button {...look} href={`mailto:${ctx.contactEmail}`}>
            {a.label}
          </Button>
        )}
        {a?.kind === 'portal' && (
          <Button {...look} disabled={portal.busy} onClick={() => void portal.open()}>
            {portal.busy ? 'Opening Stripe…' : a.label}
          </Button>
        )}
        {a?.kind === 'keep' && (
          <Button {...look} disabled={keeping} onClick={() => void keep()}>
            {keeping ? 'Keeping…' : a.label}
          </Button>
        )}
        {a?.kind === 'restart' && (
          <Button {...look} onClick={onRestart}>
            {a.label}
          </Button>
        )}
        {a?.kind === 'card' && (
          <Button {...look} onClick={onCard}>
            {a.label}
          </Button>
        )}
      </StatusBanner>
      {portal.error && <Notice tone="danger" live title={portal.error} />}
      <ResultNotice result={result} />
    </>
  );
}
