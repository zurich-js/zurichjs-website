/** What a ticket's holder can change: their answers to the event's questions, and giving up the seat. */
import { useRef, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Heading } from '@zurichjs/design/islands/Heading';
import { Modal } from '@zurichjs/design/islands/Modal';
import { ticketApi, type Answer, type Question } from '~/lib/tickets';
import { Appear, SubmitButton, useFocusFirstError, useSubmitOnce } from '../forms/shared.tsx';
import { Questions, toAnswers, toDraft, unanswered } from './questions.tsx';

export default function TicketActions({ token, paid, questions, answers }: { token: string; paid: boolean; questions: Question[]; answers: Answer[] }) {
  return (
    <>
      {questions.length > 0 && <YourAnswers token={token} questions={questions} answers={answers} />}
      {!paid && <GiveUp token={token} />}
    </>
  );
}

function YourAnswers({ token, questions, answers }: { token: string; questions: Question[]; answers: Answer[] }) {
  const [draft, setDraft] = useState(() => toDraft(answers));
  const [tried, setTried] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const { busy, run } = useSubmitOnce();
  const formRef = useRef<HTMLFormElement>(null);
  const focusError = useFocusFirstError(formRef);
  const submit = (e: Event) => {
    e.preventDefault();
    setSaid(null);
    if (unanswered(questions, draft).length) {
      setTried(true);
      return focusError();
    }
    void run(async () => {
      const r = await ticketApi('answers', { token, answers: toAnswers(questions, draft) });
      setSaid(r.ok ? { ok: true, text: 'Saved.' } : { ok: false, text: r.error });
    });
  };
  return (
    <form ref={formRef} onSubmit={submit} noValidate class="flex flex-col gap-4">
      <Heading size="subsection">Your answers</Heading>
      <Questions questions={questions} draft={draft} onChange={setDraft} tried={tried} prefix="me" />
      <div class="flex flex-wrap items-center gap-3">
        <SubmitButton variant="secondary" busy={busy}>
          {busy ? 'Saving…' : 'Save your answers'}
        </SubmitButton>
        <span role="status" class={said && !said.ok ? 'text-meta text-danger' : 'text-meta text-success'}>
          <Appear text={said?.text} />
        </span>
      </div>
    </form>
  );
}

function GiveUp({ token }: { token: string }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const { busy, run } = useSubmitOnce();
  const cancel = () =>
    run(async () => {
      setError('');
      const r = await ticketApi('cancel', { token });
      // The server renders the ticket as it is now.
      if (r.ok) return location.reload();
      setError(r.error);
    });
  return (
    <section class="flex flex-col items-start gap-3">
      <Heading size="subsection">Can’t come?</Heading>
      <p class="m-0 max-w-reading text-body text-ink-2">Cancel your ticket, and someone else gets your seat.</p>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Cancel my ticket
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} labelledBy="h-cancel">
        <Heading id="h-cancel" size="subsection">
          Cancel your ticket?
        </Heading>
        <p class="m-0 text-body text-ink-2">
          Your seat goes to someone else, and your ticket stops working. If you change your mind, you need a new ticket, and there may be none left.
        </p>
        <span role="alert" class="text-meta text-danger empty:hidden">
          <Appear text={error} />
        </span>
        <div class="flex flex-wrap gap-3">
          <Button variant="primary" disabled={busy} onClick={() => void cancel()}>
            {busy ? 'Cancelling…' : 'Yes, cancel it'}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => setOpen(false)}>
            Keep my ticket
          </Button>
        </div>
      </Modal>
    </section>
  );
}
