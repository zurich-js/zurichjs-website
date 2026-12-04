/**
 * A raffle's entry form in the board's view: the questions it asks besides the name and email, the
 * preview of the entry page, and once entries opened, what entrants answered (tallies for choices,
 * the texts without who gave them). The board edits the questions until entries open; opening
 * freezes them. The rules are in /api/membership/admin/raffles/[id] (action `questions`).
 */
import { useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Checkbox, ChipGroup, TextArea, TextField } from '@zurichjs/design/islands/Field';
import type { AdminRaffleView } from '../../../server/raffle.ts';
import { post } from '../admin-api.ts';
import { RAFFLES } from './RaffleForm.tsx';
import { Notice, inputChecked, inputValue } from './shared.tsx';

const MAX = 5;

type Draft = { label: string; kind: 'text' | 'choice'; options: string; required: boolean };
const toDraft = (q: AdminRaffleView['questions'][number]): Draft => ({ label: q.label, kind: q.kind, options: q.options.join('\n'), required: q.required });

export function RaffleQuestions({ r, onSignedOut, onChanged }: { r: AdminRaffleView; onSignedOut: () => void; onChanged: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState<Draft[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; index?: number } | null>(null);
  const [done, setDone] = useState('');

  const start = () => {
    setRows(r.questions.length ? r.questions.map(toDraft) : [{ label: '', kind: 'choice', options: '', required: false }]);
    setError(null);
    setDone('');
    setEditing(true);
  };
  const change = (i: number, patch: Partial<Draft>) => setRows(rows.map((row, j) => (j === i ? { ...row, ...patch } : row)));
  const save = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const questions = rows.map((q) => ({ label: q.label, kind: q.kind, required: q.required, options: q.kind === 'choice' ? q.options.split('\n') : [] }));
    const { status, body } = await post<{ raffle: AdminRaffleView }>(`${RAFFLES}/${encodeURIComponent(r.id)}`, { action: 'questions', questions });
    setBusy(false);
    if (status === 401) return onSignedOut();
    if (status !== 200) {
      const index = body.field?.startsWith('question-') ? Number(body.field.slice('question-'.length)) : undefined;
      return setError({ message: body.error ?? 'That did not work.', index });
    }
    setEditing(false);
    setDone(questions.length ? 'Questions saved. Check them in the preview.' : 'Questions removed: the form asks for a name and an email only.');
    await onChanged();
  };

  const previewable = !['discarded', 'declined'].includes(r.stage);
  return (
    <section aria-label="Entry form" class="flex flex-col gap-3">
      <h4 class="m-0 text-compact font-bold">Entry form</h4>
      {r.questions.length ? (
        <ol class="m-0 flex flex-col gap-1 pl-5 text-compact">
          {r.questions.map((q) => (
            <li key={q.id}>
              {q.label}
              {q.required ? '' : ' (optional)'}
              {q.kind === 'choice' ? `: ${q.options.join(', ')}` : ', free answer'}
            </li>
          ))}
        </ol>
      ) : (
        <p class="m-0 text-compact text-ink-2">Name or nickname, email and the rules box. No questions.</p>
      )}
      {!r.questionsEditable && r.questions.length > 0 && <p class="m-0 text-compact text-ink-2">Frozen: entries opened with these questions.</p>}
      {!editing && (
        <div class="flex flex-wrap gap-3">
          {r.questionsEditable && (
            <Button variant="secondary" disabled={busy} aria-expanded={false} onClick={start}>
              {r.questions.length ? 'Edit questions' : 'Add questions'}
            </Button>
          )}
          {previewable && (
            <Button variant="secondary" href={`/raffle?r=${encodeURIComponent(r.id)}&preview=1`} external>
              Preview entry page
            </Button>
          )}
        </div>
      )}
      {editing && (
        <form class="flex flex-col gap-4" noValidate onSubmit={save}>
          <p class="m-0 text-compact text-ink-2">
            Up to {MAX} questions. Ask only what the raffle needs: only the board sees the answers, never the sponsor, and they are erased with the names and emails. Opening
            entries freezes them.
          </p>
          {rows.map((q, i) => (
            <fieldset key={i} class="m-0 flex min-w-0 flex-col gap-3 border-0 border-t border-grey-line p-0 pt-4">
              <legend class="mb-2 p-0 text-compact font-bold">Question {i + 1}</legend>
              <TextField label="Text" maxLength={200} value={q.label} invalid={error?.index === i} onInput={(e) => change(i, { label: inputValue(e) })} />
              <ChipGroup
                label={`Question ${i + 1}: answer`}
                value={q.kind}
                onChange={(kind) => change(i, { kind })}
                options={[
                  { value: 'choice', label: 'One of a few options' },
                  { value: 'text', label: 'Free answer' },
                ]}
              />
              {q.kind === 'choice' && (
                <TextArea
                  label="Options"
                  hint="One per line, 2 to 8."
                  rows={4}
                  value={q.options}
                  onInput={(e) => change(i, { options: (e.target as HTMLTextAreaElement).value })}
                />
              )}
              <Checkbox label="Required to enter" checked={q.required} onChange={(e) => change(i, { required: inputChecked(e) })} />
              <div>
                <Button variant="plain" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                  Remove question {i + 1}
                </Button>
              </div>
            </fieldset>
          ))}
          {rows.length < MAX && (
            <div>
              <Button variant="secondary" onClick={() => setRows([...rows, { label: '', kind: 'choice', options: '', required: false }])}>
                Add a question
              </Button>
            </div>
          )}
          <div class="flex flex-wrap gap-3">
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save questions'}
            </Button>
            <Button variant="secondary" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {error && <Notice kind="error">{error.message}</Notice>}
      {done && <Notice kind="done">{done}</Notice>}
      {r.answers && (
        <div class="flex flex-col gap-2">
          <h4 class="m-0 text-compact font-bold">Answers</h4>
          {r.answers.map((a) => (
            <div key={a.id} class="flex flex-col gap-1 text-compact">
              <span class="font-bold">{a.label}</span>
              <span class="text-ink-2">
                {a.answered} answered, {a.unanswered} not.
              </span>
              {a.kind === 'choice' ? (
                <ul class="m-0 flex list-none flex-col gap-0.5 p-0">
                  {a.options.map((o) => (
                    <li key={o.option}>
                      {o.option}: {o.count}
                    </li>
                  ))}
                </ul>
              ) : (
                a.texts.length > 0 && (
                  <details>
                    <summary>Show the {a.texts.length === 1 ? 'answer' : `${a.texts.length} answers`}</summary>
                    <ul class="m-0 flex flex-col gap-0.5 pl-5">
                      {a.texts.map((t, j) => (
                        <li key={j}>{t}</li>
                      ))}
                    </ul>
                  </details>
                )
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
