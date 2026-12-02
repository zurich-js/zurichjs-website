/**
 * The raffle entry page (/raffle?r=…). Reads the raffle (GET /api/raffle/info) and enters it
 * (POST /api/raffle/entries): a name or nickname, an email, the rules box, and answers to the
 * raffle's optional questions. Entering is free and never depends on any other choice or answer.
 * The answer is the same whether the email entered before.
 *
 * With `preview` (the board, in /admin/sponsors) it shows the given view and sends nothing.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Checkbox, ChipGroup, TextField, isEmail } from '@zurichjs/design/islands/Field';
import { Heading } from '@zurichjs/design/islands/Heading';
import { Notice } from '@zurichjs/design/islands/Notice';
import { Tag } from '@zurichjs/design/islands/Tag';
import { cardClass } from '@zurichjs/design/recipes';
import type { PublicRaffleView } from '../../server/raffle.ts';
import { Honeypot, honeypotValue, useFocusWhen } from './forms/shared.tsx';

type Load = { kind: 'loading' } | { kind: 'missing' } | { kind: 'error'; message: string } | { kind: 'ready'; raffle: PublicRaffleView };

const body = 'm-0 text-body text-ink-2 text-pretty';
/** What the sharing box covers: the answers too when the raffle asks questions. */
const shared = (answers: boolean) => (answers ? 'name, email and answers' : 'name and email');
const closing = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

export default function RaffleEntry({ contactEmail, preview }: { contactEmail: string; preview?: PublicRaffleView }) {
  const [load, setLoad] = useState<Load>(preview ? { kind: 'ready', raffle: preview } : { kind: 'loading' });
  const [f, setF] = useState({ name: '', email: '', rules: false, share: false });
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({});
  const [previewSent, setPreviewSent] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [recovery, setRecovery] = useState<'idle' | 'busy' | 'accepted' | 'error'>('idle');
  const [sent, setSent] = useState(false);
  const sentRef = useFocusWhen<HTMLDivElement>(sent);
  const formRef = useRef<HTMLFormElement>(null);
  const id = typeof location === 'undefined' ? '' : (new URLSearchParams(location.search).get('r') ?? '');

  const fetchRaffle = async () => {
    setLoad({ kind: 'loading' });
    const res = await fetch(`/api/raffle/info?r=${encodeURIComponent(id)}`).catch(() => null);
    if (res?.status === 404) return setLoad({ kind: 'missing' });
    const data = res ? ((await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; raffle?: PublicRaffleView }) : null;
    if (!res?.ok || !data?.raffle) return setLoad({ kind: 'error', message: data?.error ?? 'We couldn’t load the raffle. Check your connection and try again.' });
    setLoad({ kind: 'ready', raffle: data.raffle });
  };
  useEffect(() => {
    if (preview) return setLoad({ kind: 'ready', raffle: preview });
    void fetchRaffle();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, or when the board's preview changes
  }, [preview]);

  const local: Record<string, string> = {
    ...(f.name.trim() ? {} : { name: 'Enter a name or nickname.' }),
    ...(isEmail(f.email) ? {} : { email: 'Enter an email like name@example.com.' }),
    ...(f.rules ? {} : { rules: 'Accept the raffle rules to enter.' }),
  };
  const errorOf = (k: string) => (tried ? local[k] : undefined) ?? (error?.field === k ? error.message : undefined);

  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    if (Object.keys(local).length) return;
    if (preview) return setPreviewSent(true);
    setBusy(true);
    setError(null);
    // The honeypot travels as `company`: a person never fills it in.
    const company = honeypotValue(formRef.current);
    const res = await fetch('/api/raffle/entries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        raffleId: id,
        name: f.name,
        email: f.email,
        rules: f.rules,
        answers,
        share: f.share,
        noticeVersion: load.kind === 'ready' ? load.raffle.sharing?.version : null,
        company,
      }),
    }).catch(() => null);
    setBusy(false);
    const data = res ? ((await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; field?: string }) : null;
    if (!res?.ok || !data?.ok) return setError({ field: data?.field, message: data?.error ?? 'We couldn’t reach the site. Check your connection and try again.' });
    setSent(true);
  };

  const requestLink = async (event: Event) => {
    event.preventDefault();
    if (recovery === 'busy') return;
    setRecovery('busy');
    const reply = await fetch('/api/raffle/entries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'recover', raffleId: id, email: recoveryEmail }),
    }).catch(() => null);
    setRecovery(reply?.ok ? 'accepted' : 'error');
  };

  if (load.kind === 'loading')
    return (
      <p role="status" class={body}>
        Loading the raffle…
      </p>
    );
  if (load.kind === 'missing') return <p class={`${body} max-w-form`}>There is no raffle at this address. Check the link, or ask us at {contactEmail}.</p>;
  if (load.kind === 'error')
    return (
      <div class="flex max-w-form flex-col gap-4">
        <Notice tone="danger" live title={load.message} />
        <div>
          <Button variant="secondary" onClick={() => void fetchRaffle()}>
            Try again
          </Button>
        </div>
      </div>
    );

  const r = load.raffle;
  const pick = (id: string, option: string) => {
    const now = [answers[id] ?? []].flat();
    setAnswers({ ...answers, [id]: now.includes(option) ? now.filter((o) => o !== option) : [...now, option] });
  };
  return (
    <div class="grid grid-cols-auto-lg items-start gap-12">
      <section aria-labelledby="h-prize" class="flex flex-col gap-3.5">
        <Heading id="h-prize">
          {r.quantity > 1 ? `${r.quantity} × ` : ''}
          {r.prize}
        </Heading>
        <p class={body}>
          At {r.eventTitle}, {r.eventDateLabel}. {r.sponsorRole === 'on_behalf' ? `Run by ZurichJS on behalf of ${r.sponsorName}.` : `Raffle supported by ${r.sponsorName}.`}
        </p>
        <p class={body}>
          ZurichJS runs the draw and keeps your entry.{' '}
          {r.sharing ? `${r.sponsorName} gets your details only if you tick the optional box.` : `${r.sponsorName} does not get your details.`}
        </p>
        {r.state === 'open' && r.closesAt && <p class={body}>Entries close on {closing(r.closesAt)}.</p>}
        {r.state === 'drawn' && r.winningCodes.length > 0 && (
          <div class="flex flex-wrap items-center gap-3">
            <span class="text-body">Winning claim code</span>
            {r.winningCodes.map((c) => (
              <Tag key={c} tone="black" size="md">
                {c}
              </Tag>
            ))}
          </div>
        )}
        {r.state === 'drawn' && <p class={body}>Find your claim code in your entry email.</p>}
        {r.state === 'closed' && <p class={body}>Entries are closed. The winning claim code shows here after the draw.</p>}
        {r.state === 'cancelled' && <p class={body}>This raffle was cancelled.</p>}
        {r.rulesUrl && (
          <a class="font-bold text-black" href={r.rulesUrl} target="_blank" rel="noopener">
            Raffle rules
          </a>
        )}
        {r.sponsorPrivacyUrl && (
          <a class="font-bold text-black" href={r.sponsorPrivacyUrl} target="_blank" rel="noopener">
            {r.sponsorName}’s privacy notice
          </a>
        )}
      </section>
      {r.state === 'open' &&
        (previewSent ? (
          <Notice tone="success" live title="Preview: nothing was sent">
            <p class="m-0 text-body">Entrants see a confirmation here and get an email with their claim code.</p>
          </Notice>
        ) : sent ? (
          <Notice tone="success" live as="h2" focusRef={sentRef} title="Check your email">
            <p class="m-0 text-body">Your entry counts. Check {f.email.trim().toLowerCase()} for your claim code and private link. You can request another link below.</p>
          </Notice>
        ) : (
          <form ref={formRef} onSubmit={submit} noValidate class={cardClass('outline', 'lg')}>
            <Heading as="h2" size="card">
              Enter the raffle
            </Heading>
            <TextField
              label="Name or nickname"
              autoComplete="nickname"
              value={f.name}
              invalid={!!errorOf('name')}
              error={errorOf('name')}
              onInput={(e) => setF({ ...f, name: (e.target as HTMLInputElement).value })}
            />
            <TextField
              label="Email"
              type="email"
              autoComplete="email"
              value={f.email}
              invalid={!!errorOf('email')}
              error={errorOf('email')}
              hint="Only to send your claim code and to contact you if you win."
              onInput={(e) => setF({ ...f, email: (e.target as HTMLInputElement).value })}
            />
            <Checkbox
              label={
                <>
                  I accept the{' '}
                  <a class="font-bold text-black" href={r.rulesUrl ?? '#'} target="_blank" rel="noopener">
                    raffle rules
                  </a>
                </>
              }
              checked={f.rules}
              onChange={(e) => setF({ ...f, rules: (e.target as HTMLInputElement).checked })}
            />
            {errorOf('rules') && <p class="m-0 text-compact text-danger">{errorOf('rules')}</p>}
            {r.questions.length > 0 && (
              <div class="flex flex-col gap-4">
                <p class="m-0 text-compact text-ink-2 text-pretty">Optional questions. Skip any of them: your answers never change your chances.</p>
                {r.questions.map((q) =>
                  q.kind === 'text' ? (
                    <TextField
                      key={q.id}
                      label={q.label}
                      maxLength={200}
                      value={(answers[q.id] as string | undefined) ?? ''}
                      invalid={error?.field === `answers.${q.id}`}
                      error={error?.field === `answers.${q.id}` ? error.message : undefined}
                      onInput={(e) => setAnswers({ ...answers, [q.id]: (e.target as HTMLInputElement).value })}
                    />
                  ) : q.kind === 'single' ? (
                    <ChipGroup
                      key={q.id}
                      label={q.label}
                      value={(answers[q.id] as string | undefined) ?? ''}
                      onChange={(v) => setAnswers({ ...answers, [q.id]: v })}
                      options={[...q.options.map((o) => ({ value: o, label: o })), { value: '', label: 'Prefer not to say' }]}
                    />
                  ) : (
                    <fieldset key={q.id} class="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
                      <legend class="mb-2 p-0 text-compact font-bold">{q.label}</legend>
                      {q.options.map((o) => (
                        <Checkbox key={o} label={o} checked={[answers[q.id] ?? []].flat().includes(o)} onChange={() => pick(q.id, o)} />
                      ))}
                    </fieldset>
                  ),
                )}
              </div>
            )}
            {r.sharing && (
              <div class="flex flex-col gap-1.5">
                <Checkbox
                  label={`Optional: let ${r.sponsorName} have my ${shared(r.sharing.answers)} to ${r.sharing.purpose}.`}
                  checked={f.share}
                  onChange={(e) => setF({ ...f, share: (e.target as HTMLInputElement).checked })}
                />
                <p class="m-0 text-compact text-ink-2 text-pretty">
                  It does not change your entry or the draw. It counts once you confirm your email, and you can withdraw it any time from the link we send.{' '}
                  <a class="font-bold text-black" href={r.sharing.sponsorPrivacyUrl} target="_blank" rel="noopener">
                    {r.sponsorName}’s privacy notice
                  </a>
                  ,{' '}
                  <a class="font-bold text-black" href={r.sharing.noticeUrl} target="_blank" rel="noopener">
                    our raffle notice
                  </a>
                  .
                </p>
              </div>
            )}
            <Honeypot />
            {error && !['name', 'email', 'rules'].includes(error.field ?? '') && !error.field?.startsWith('answers.') && <Notice tone="danger" live title={error.message} />}
            <div>
              <Button type="submit" variant="primary" disabled={busy}>
                {busy ? 'Entering…' : 'Enter'}
              </Button>
            </div>
          </form>
        ))}
      <details hidden={!!preview}>
        <summary>Request another entry link</summary>
        <form class="flex max-w-form flex-col gap-3" onSubmit={requestLink}>
          <TextField
            label="Email used to enter"
            type="email"
            required
            value={recoveryEmail}
            onInput={(e) => {
              setRecoveryEmail(e.currentTarget.value);
              setRecovery('idle');
            }}
          />
          <Button variant="secondary" type="submit" disabled={recovery === 'busy'}>
            Request link
          </Button>
          {recovery === 'accepted' && (
            <Notice live tone="success" title="Request received">
              If this email has an entry, a private link will follow.
            </Notice>
          )}
          {recovery === 'error' && <Notice live tone="danger" title="Couldn’t request a link. Try again." />}
        </form>
      </details>
    </div>
  );
}
