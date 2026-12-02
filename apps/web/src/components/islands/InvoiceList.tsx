/**
 * The paid invoices of a sponsorship, with Download, on /partners/account. Loaded on their own, so
 * the rest of the page never waits.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Disclosure } from '@zurichjs/design/islands/Disclosure';
import { LoadFailed, Loading } from '@zurichjs/design/islands/Loading';
import { Notice } from '@zurichjs/design/islands/Notice';
import { Tag } from '@zurichjs/design/islands/Tag';
import { longDate } from '../../server/dates.ts';
import type { InvoiceList as Answer, InvoiceView } from '../../server/sponsor-invoices.ts';
import { UNREACHABLE, WRITE_DEADLINE_MS, api } from './admin-api.ts';
import { timeoutSignal } from './read-deadline.ts';

type Load = { kind: 'loading' | 'hidden' } | { kind: 'error' | 'refused'; message: string } | { kind: 'ready'; list: Answer };

const titleOf = (i: InvoiceView) => (i.kind === 'receipt' ? 'Receipt' : i.number ? `Invoice ${i.number}` : 'Invoice');

const NOTE: Partial<Record<`${InvoiceView['kind']}:${InvoiceView['file']}`, string>> = {
  'invoice:null': 'The PDF is not ready yet. Look again in a few minutes.',
  'receipt:receipt': 'This payment has no invoice. The receipt opens at our payment provider Stripe.',
  'receipt:null': 'There is no invoice or receipt for this payment. Write to us and we sort it out.',
};

/** Saves the file under the name the site gave it, or leaves for Stripe's receipt. Answers an error sentence, or null. */
async function open(path: string, onSignedOut: () => void): Promise<string | null> {
  try {
    const res = await fetch(path, { credentials: 'same-origin', signal: timeoutSignal(WRITE_DEADLINE_MS) });
    if (res.status === 401) {
      onSignedOut();
      return null;
    }
    if (!res.ok || !res.headers.get('content-type')?.startsWith('application/pdf')) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; receiptUrl?: string };
      if (!res.ok || !body.receiptUrl) return body.error ?? 'We couldn’t prepare this file right now. Try again.';
      location.assign(body.receiptUrl);
      return null;
    }
    const href = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = href;
    a.download = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'ZurichJS.pdf';
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
    return null;
  } catch {
    return UNREACHABLE;
  }
}

function Row({ url, i, onSignedOut }: { url: string; i: InvoiceView; onSignedOut: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const title = titleOf(i);
  const start = async () => {
    setBusy(true);
    setError('');
    const failed = await open(`${url}/${encodeURIComponent(i.id)}`, onSignedOut);
    setBusy(false);
    if (failed) setError(failed);
  };
  const note = NOTE[`${i.kind}:${i.file}`];
  return (
    <li class="flex flex-col gap-1">
      <div class="flex flex-col items-start gap-3 md:flex-row md:items-center md:justify-between md:gap-6">
        <div class="flex min-w-0 flex-col gap-0.5">
          <span class="flex flex-wrap items-center gap-2">
            <span class="text-body font-bold wrap-anywhere">{title}</span>
            {i.refunded && <Tag>{i.fullyRefunded ? 'Refunded' : 'Partly refunded'}</Tag>}
          </span>
          <span class="text-compact text-grey-text">
            {longDate(i.date)}, {i.amount}
          </span>
          {note && <span class="text-compact text-grey-text text-pretty">{note}</span>}
        </div>
        {i.file && (
          <Button variant="secondary" class="flex-none" disabled={busy} onClick={() => void start()}>
            {busy ? 'Preparing…' : i.file === 'pdf' ? 'Download' : 'Open'}
            <span class="sr-only">
              {' '}
              {title}, {longDate(i.date)}
            </span>
          </Button>
        )}
      </div>
      {error && <Notice tone="danger" live title={error} />}
      <Disclosure
        label={
          <>
            Details
            <span class="sr-only">
              {' '}
              of {title}, {longDate(i.date)}
            </span>
          </>
        }
      >
        <ul aria-label={`Details of ${title}`} class="m-0 flex list-none flex-col gap-0.5 p-0 text-compact text-ink-2 wrap-anywhere">
          <li>{i.what}</li>
          {i.refunded && <li>{i.fullyRefunded ? `${i.refunded} refunded, all of it.` : `${i.refunded} refunded.`}</li>}
          {i.credited && <li>Credit note {i.credited}.</li>}
        </ul>
      </Disclosure>
    </li>
  );
}

export function InvoiceList({
  url,
  heading,
  onSignedOut,
  quiet,
}: {
  /** The list's endpoint; a file is under it by its id. */
  url: string;
  /** Shown with the list, and left out with it. */
  heading?: ComponentChildren;
  onSignedOut: () => void;
  /** Says nothing while it loads or when there is none. */
  quiet?: boolean;
}) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const signedOut = useRef(onSignedOut);
  signedOut.current = onSignedOut;

  useEffect(() => {
    let current = true;
    setLoad({ kind: 'loading' });
    void api<Answer>(url).then(({ status, body }) => {
      if (!current) return;
      if (status === 401) return signedOut.current();
      if (status === 404) return setLoad({ kind: 'hidden' });
      if (status === 403) return setLoad({ kind: 'refused', message: body.error ?? 'Only the people on a sponsorship can see this.' });
      if (status !== 200 || !body.ok) return setLoad({ kind: 'error', message: body.error ?? 'We couldn’t load the invoices. Try again.' });
      setLoad({ kind: 'ready', list: { invoices: body.invoices ?? [], more: body.more === true } });
    });
    return () => {
      current = false;
    };
  }, [url, attempt]);

  const rows = (label: string, list: InvoiceView[]) => (
    <ul aria-label={label} class="m-0 flex list-none flex-col gap-6 p-0">
      {list.map((i) => (
        <Row key={i.id} url={url} i={i} onSignedOut={() => signedOut.current()} />
      ))}
    </ul>
  );

  if (load.kind === 'hidden' || (quiet && (load.kind === 'loading' || load.kind === 'refused' || (load.kind === 'ready' && !load.list.invoices.length)))) return null;
  return (
    <div class="flex flex-col gap-4">
      {heading}
      {load.kind === 'loading' && <Loading size="compact">Loading the invoices…</Loading>}
      {load.kind === 'refused' && <p class="m-0 text-compact text-grey-text text-pretty">{load.message}</p>}
      {load.kind === 'error' && <LoadFailed title={load.message} onRetry={() => setAttempt((n) => n + 1)} />}
      {load.kind === 'ready' && !load.list.invoices.length && <p class="m-0 text-compact text-grey-text text-pretty">No invoices yet. Each one shows here after the payment.</p>}
      {load.kind === 'ready' && load.list.invoices.length > 0 && (
        <>
          {rows('Invoices', load.list.invoices.slice(0, 1))}
          {load.list.invoices.length > 1 && (
            <Disclosure label={`Show all invoices (${load.list.invoices.length})`}>
              <div class="pt-4">{rows('Earlier invoices', load.list.invoices.slice(1))}</div>
            </Disclosure>
          )}
        </>
      )}
      {load.kind === 'ready' && load.list.more && <p class="m-0 text-compact text-grey-text text-pretty">There are more than we can show here. Write to us for an older one.</p>}
    </div>
  );
}
