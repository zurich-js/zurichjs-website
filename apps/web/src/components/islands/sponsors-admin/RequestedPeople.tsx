/** The people a sponsor asked the board to add, in the Contacts block: add or decline each. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Checkbox, SelectField } from '@zurichjs/design/islands/Field';
import { Heading } from '@zurichjs/design/islands/Heading';
import { Tag } from '@zurichjs/design/islands/Tag';
import { cardClass } from '@zurichjs/design/recipes';
import { shortDateTime } from '../../../server/dates.ts';
import { post } from '../admin-api.ts';
import { useSubmitOnce } from '../forms/shared.tsx';
import { BASE, Notice, ROLE_LABEL, inputChecked, inputValue, type Contact, type ContactRequest } from './shared.tsx';

interface Props {
  id: string;
  requests: ContactRequest[];
  contacts: Contact[];
  ended: boolean;
  /** What the email is: an invitation to pay, or access to a sponsorship that runs. */
  running: boolean;
  onChanged: () => void;
  onSignedOut: () => void;
}

export function RequestedPeople({ requests, onChanged, ...props }: Props) {
  const [done, setDone] = useState('');
  const doneRef = useRef<HTMLDivElement>(null);
  // The answered request leaves the list: focus moves to the result.
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);
  const answered = (text: string) => {
    setDone(text);
    onChanged();
  };
  if (!requests.length && !done) return null;
  return (
    <section aria-labelledby="h-requested" class="flex flex-col gap-3">
      <Heading as="h4" size="card" id="h-requested" focus class="scroll-mt-header">
        Requested people
      </Heading>
      {done && (
        <Notice kind="done" focusRef={doneRef}>
          {done}
        </Notice>
      )}
      {requests.length > 0 && <p class="m-0 text-compact text-ink-2">Declining emails nobody. Write to the person who asked if they should know.</p>}
      {requests.length > 0 && (
        <ul aria-labelledby="h-requested" class="m-0 flex list-none flex-col gap-3 p-0">
          {requests.map((r) => (
            <Requested key={r.id} r={r} {...props} onAnswered={answered} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Requested({
  r,
  id,
  contacts,
  ended,
  running,
  onSignedOut,
  onAnswered,
}: Omit<Props, 'requests' | 'onChanged'> & { r: ContactRequest; onAnswered: (text: string) => void }) {
  const [role, setRole] = useState<Contact['role']>('other');
  const [sendEmail, setSendEmail] = useState(true);
  const [busy, setBusy] = useState<'' | 'add' | 'decline'>('');
  const [error, setError] = useState('');
  const { run } = useSubmitOnce();
  const had = contacts.find((c) => c.email === r.email);

  const answer = (action: 'add' | 'decline') =>
    run(async () => {
      setBusy(action);
      setError('');
      const { status, body } = await post<{ contact?: Contact; emailed?: number }>(
        `${BASE}/${id}/contact-requests/${r.id}`,
        action === 'add' ? { action, role, sendEmail } : { action },
      );
      setBusy('');
      if (status === 401) return onSignedOut();
      if (status !== 200) return setError(body.error ?? 'Could not save your answer. Reload the page to check.');
      if (action === 'decline') return onAnswered(`Declined. Nobody was emailed about ${r.name}.`);
      const added = had ? `${r.name} was a contact already.` : `${r.name} added.`;
      if (body.contact?.pending) return onAnswered(`${added} They were invited by a colleague and still have to sign in and accept. Nothing was emailed.`);
      onAnswered(
        `${added} ${
          body.emailed
            ? `${running ? 'Sign-in email' : 'Invitation'} sent to ${r.email}.`
            : sendEmail
              ? `The email was not sent. Use ${running ? 'Email sign-in link' : 'Resend invitation'} below.`
              : 'Nothing was emailed.'
        }`,
      );
    });

  return (
    <li class={cardClass('outline', 'md')}>
      <div class="flex min-w-0 flex-col gap-1">
        <span class="flex flex-wrap items-center gap-2">
          <span class="text-body font-bold break-words">{r.name}</span>
          {had && <Tag>Already a contact</Tag>}
        </span>
        <span class="text-compact break-all">{r.email}</span>
        {r.note && <span class="text-compact break-words">What for: {r.note}</span>}
        <span class="text-meta text-grey-text">
          Asked by {r.requestedBy ?? 'a contact removed since'}, {shortDateTime(r.createdAt)}
        </span>
      </div>
      {!ended && (
        <div class="flex max-w-form flex-col gap-3">
          {!had && (
            <SelectField label="Role" name={`role-${r.id}`} value={role} onChange={(e) => setRole(inputValue(e) as Contact['role'])}>
              {(Object.keys(ROLE_LABEL) as Contact['role'][]).map((k) => (
                <option key={k} value={k}>
                  {ROLE_LABEL[k]}
                </option>
              ))}
            </SelectField>
          )}
          <Checkbox
            label={running ? 'Email them how to sign in' : 'Email them the invitation'}
            name={`email-${r.id}`}
            checked={sendEmail}
            onChange={(e) => setSendEmail(inputChecked(e))}
          />
        </div>
      )}
      <div class="flex flex-wrap items-center gap-3">
        {!ended && (
          <Button variant="primary" grow disabled={!!busy} onClick={() => void answer('add')}>
            {busy === 'add' ? 'Saving…' : had ? 'Mark as added' : 'Add'}
          </Button>
        )}
        <Button variant="secondary" grow disabled={!!busy} onClick={() => void answer('decline')}>
          {busy === 'decline' ? 'Declining…' : 'Decline'}
        </Button>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
    </li>
  );
}
