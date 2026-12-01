/** Ask us to add a colleague. The board adds them: the page never says who has access. */
import { useRef, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { TextField, isEmail } from '@zurichjs/design/islands/Field';
import { optional, useFocusFirstError, useSubmitOnce } from '../forms/shared.tsx';
import { Group } from './layout.tsx';
import { Actions, ResultNotice, body, call, useResult, type Fail } from './shared.tsx';
import { SECTION } from './status.ts';
import type { Ctx } from './types.ts';

const EMPTY = { name: '', email: '', note: '' };
type Field = keyof typeof EMPTY;

export function AddPerson({ ctx }: { ctx: Ctx }) {
  const [form, setForm] = useState(EMPTY);
  const [tried, setTried] = useState(false);
  const [refused, setRefused] = useState<Fail | null>(null);
  const { busy, run } = useSubmitOnce();
  const result = useResult();
  const formRef = useRef<HTMLFormElement>(null);
  const focusError = useFocusFirstError(formRef);
  const local: Record<Field, string> = {
    name: form.name.trim() ? '' : 'Add their name.',
    email: isEmail(form.email) ? '' : 'Enter an email like name@example.com.',
    note: '',
  };
  const field = (name: Field) => {
    const error = (tried && local[name]) || (refused?.field === name && refused.error) || undefined;
    return {
      name,
      value: form[name],
      error,
      invalid: !!error,
      autoComplete: 'off',
      onInput: (e: Event) => setForm({ ...form, [name]: (e.target as HTMLInputElement).value }),
    };
  };

  const send = async () => {
    result.set(null);
    setRefused(null);
    if (local.name || local.email) {
      setTried(true);
      focusError();
      return;
    }
    const r = await call('/api/sponsorship/contact-requests', { json: { name: form.name.trim(), email: form.email.trim(), note: form.note.trim() } }, ctx);
    if (!r) return;
    if (!r.ok) {
      setRefused(r);
      if (r.field && r.field in EMPTY) focusError();
      else result.set({ tone: 'danger', text: r.error });
      return;
    }
    setTried(false);
    setForm(EMPTY);
    result.set({ tone: 'success', text: 'Request sent. We will add them and email them.' });
  };

  return (
    <Group id={SECTION.person} title="Add a person">
      <p class={body}>Need a colleague to have access? Tell us who, and we add them.</p>
      <form
        ref={formRef}
        noValidate
        aria-labelledby={SECTION.person}
        class="flex max-w-form flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(send);
        }}
      >
        <div class="grid grid-cols-1 gap-5 md:grid-cols-2">
          <TextField label="Name" {...field('name')} />
          <TextField label="Work email" type="email" {...field('email')} />
        </div>
        <TextField label={optional('What for')} hint="For example invoices." {...field('note')} />
        <ResultNotice result={result} />
        <Actions>
          <Button type="submit" variant="secondary" disabled={busy}>
            {busy ? 'Sending…' : 'Request'}
          </Button>
        </Actions>
      </form>
    </Group>
  );
}
