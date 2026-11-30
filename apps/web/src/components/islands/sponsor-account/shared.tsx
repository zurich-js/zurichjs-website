/** Small pieces every part of /partners/account uses: calls to the API, results of an action, rows and links. */
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Notice } from '@zurichjs/design/islands/Notice';
import { api } from '../admin-api.ts';
import { useFocusWhen } from '../forms/shared.tsx';
import type { Ctx } from './types.ts';

export type Fail = { error: string; field?: string };
type Result<T> = ({ ok: true } & T) | ({ ok: false } & Fail);
export type Message = { tone: 'success' | 'danger' | 'note'; text: ComponentChildren };

export const body = 'm-0 text-body text-ink-2 text-pretty';
export const hint = 'm-0 text-compact text-grey-text text-pretty';
export const inlineLink = 'font-bold text-black';

/** One JSON (or multipart) call to the API. 401 signs the page out; a network failure becomes an error sentence. */
export async function call<T extends object>(
  path: string,
  init: { method?: string; json?: unknown; form?: FormData },
  ctx: Pick<Ctx, 'contactEmail' | 'onSignedOut'>,
): Promise<Result<T> | null> {
  const method = init.method ?? 'POST';
  const payload = init.form ? { body: init.form } : method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.json ?? {}) } : {};
  const { status, body: data } = await api<T>(path, { method, ...payload });
  if (status === 401) {
    ctx.onSignedOut();
    return null;
  }
  if (status < 200 || status >= 300 || !data.ok) return { ok: false, error: data.error ?? `That did not work. Write to ${ctx.contactEmail}.`, field: data.field };
  return { ...data, ok: true };
}

/** The result of an action, shown next to where it happened and focused so it is read out. */
export function useResult() {
  const [message, setMessage] = useState<Message | null>(null);
  const ref = useFocusWhen<HTMLDivElement>(!!message);
  return { message, set: setMessage, ref };
}

export function ResultNotice({ result }: { result: ReturnType<typeof useResult> }) {
  return result.message ? <Notice tone={result.message.tone} live focusRef={result.ref} title={result.message.text} /> : null;
}

/** Buttons side by side from the breakpoint, full width (stacked) below it. */
export function Actions({ children }: { children: ComponentChildren }) {
  return <div class="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-center">{children}</div>;
}

export function Rows({ rows }: { rows: [string, ComponentChildren][] }) {
  return (
    <dl class="m-0 grid grid-cols-1 gap-x-6 gap-y-4 md:grid-cols-2 lg:grid-cols-3">
      {rows.map(([k, v]) => (
        <div key={k} class="flex min-w-0 flex-col gap-0.5">
          <dt class="text-meta text-grey-text">{k}</dt>
          <dd class="m-0 text-lead font-bold break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Mail({ email }: { email: string }) {
  return (
    <a href={`mailto:${email}`} class={inlineLink}>
      {email}
    </a>
  );
}

/** Stripe's billing portal: the card, the billing email and receipts. */
export function usePortal(ctx: Ctx) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const open = async () => {
    setBusy(true);
    setError('');
    const r = await call<{ url: string }>('/api/sponsorship/portal', {}, ctx);
    if (!r) return;
    if (!r.ok) {
      setBusy(false);
      return setError(r.error);
    }
    location.assign(r.url);
  };
  return { busy, error, open };
}

export function PortalButton({ ctx }: { ctx: Ctx }) {
  const portal = usePortal(ctx);
  return (
    <>
      <Button variant="secondary" disabled={portal.busy} onClick={() => void portal.open()}>
        {portal.busy ? 'Opening Stripe…' : 'Open card and receipts'}
      </Button>
      {portal.error && (
        <div class="md:basis-full">
          <Notice tone="danger" live title={portal.error} />
        </div>
      )}
    </>
  );
}
