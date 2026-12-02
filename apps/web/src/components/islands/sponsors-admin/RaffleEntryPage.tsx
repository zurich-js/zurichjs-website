/**
 * A raffle's entry page, in the board's view (docs/domains/sponsorship/raffles.md, "The entry page"):
 * how the sponsor is named, the sponsor's privacy notice, up to three optional questions and the
 * planned sharing purpose, editable until entries open; and a preview of the page entrants see,
 * which sends nothing. The rules are in /api/membership/admin/raffles/[id] (`entry_page`, `preview`).
 */
import { useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { ChipGroup, TextArea, TextField } from '@zurichjs/design/islands/Field';
import { Heading } from '@zurichjs/design/islands/Heading';
import { cardClass } from '@zurichjs/design/recipes';
import type { QuestionKind } from '@zurichjs/raffle';
import type { EntryPageSummary, EntryPreview } from '../../../server/raffle.ts';
import RaffleEntry from '../RaffleEntry.tsx';
import { post } from '../admin-api.ts';
import { RAFFLES } from './RaffleForm.tsx';
import { Notice, inputValue } from './shared.tsx';

type Draft = { label: string; kind: QuestionKind; options: string };
const KIND_LABEL: Record<QuestionKind, string> = { single: 'One answer', multi: 'Several answers', text: 'Short text' };
const MAX_QUESTIONS = 3;

const toDraft = (p: EntryPageSummary) => ({
  sponsorRole: p.sponsorRole,
  sponsorPrivacyUrl: p.sponsorPrivacyUrl ?? '',
  sharePurpose: p.plannedSharePurpose ?? '',
  questions: p.questions.map((q): Draft => ({ label: q.label, kind: q.kind, options: q.options.join('\n') })),
});

/** One line for the card: what entrants see about the sponsor and what they are asked. */
function summary(p: EntryPageSummary) {
  const parts = [p.sponsorRole === 'on_behalf' ? 'Run on behalf of the sponsor' : 'Supported by the sponsor'];
  parts.push(p.questions.length ? `${p.questions.length} optional ${p.questions.length === 1 ? 'question' : 'questions'}` : 'no questions');
  parts.push(p.sponsorPrivacyUrl ? 'sponsor’s privacy notice linked' : 'no sponsor privacy notice');
  if (p.plannedSharePurpose) parts.push('sharing planned');
  return `${parts.join(', ')}.`;
}

export function RaffleEntryPage({ raffleId, page, onSignedOut, onSaved }: { raffleId: string; page: EntryPageSummary; onSignedOut: () => void; onSaved: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [d, setD] = useState(() => toDraft(page));
  const [preview, setPreview] = useState<EntryPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  const [done, setDone] = useState('');

  const call = async (body: object) => {
    setBusy(true);
    setError(null);
    setDone('');
    const res = await post<{ preview?: EntryPreview }>(`${RAFFLES}/${encodeURIComponent(raffleId)}`, body);
    setBusy(false);
    if (res.status === 401) return onSignedOut();
    if (res.status !== 200) return setError({ field: res.body.field, message: res.body.error ?? 'That did not work.' });
    return res.body;
  };
  const showPreview = async () => {
    if (preview) return setPreview(null);
    const body = await call({ action: 'preview' });
    if (body?.preview) setPreview(body.preview);
  };
  const save = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    const body = await call({
      action: 'entry_page',
      sponsorRole: d.sponsorRole,
      sponsorPrivacyUrl: d.sponsorPrivacyUrl,
      sharePurpose: d.sharePurpose,
      questions: d.questions.map((q) => ({ label: q.label, kind: q.kind, options: q.kind === 'text' ? [] : q.options.split('\n') })),
    });
    if (!body) return;
    setEditing(false);
    setDone('Entry page saved. Opening entries freezes it.');
    if (body.preview) setPreview(body.preview);
    await onSaved();
  };
  const setQ = (i: number, next: Partial<Draft>) => setD({ ...d, questions: d.questions.map((q, j) => (j === i ? { ...q, ...next } : q)) });
  const errorOf = (field: string) => (error?.field === field ? error.message : undefined);

  return (
    <div class="flex flex-col gap-3">
      <Heading as="h4" size="card">
        Entry page
      </Heading>
      <p class="m-0 text-compact text-ink-2">{summary(page)}</p>
      <div class="flex flex-wrap gap-3">
        {page.editable && (
          <Button
            variant={editing ? 'primary' : 'secondary'}
            aria-expanded={editing}
            disabled={busy}
            onClick={() => {
              setD(toDraft(page));
              setError(null);
              setEditing(!editing);
            }}
          >
            Edit entry page
          </Button>
        )}
        <Button variant="secondary" aria-expanded={!!preview} disabled={busy} onClick={() => void showPreview()}>
          {preview ? 'Hide preview' : 'Preview entry page'}
        </Button>
      </div>
      {editing && (
        <form class="flex flex-col gap-4" noValidate onSubmit={save}>
          <ChipGroup
            label="How entrants see the sponsor"
            value={d.sponsorRole}
            onChange={(v) => setD({ ...d, sponsorRole: v })}
            options={[
              { value: 'supported', label: 'Raffle supported by' },
              { value: 'on_behalf', label: 'Run by ZurichJS on behalf of' },
            ]}
          />
          <p class="m-0 text-compact text-ink-2">
            Either way ZurichJS runs the draw and keeps the entries. The sponsor gets contacts only through a release, from entrants who ticked the box.
          </p>
          <TextField
            label="The sponsor’s privacy notice (https, optional)"
            hint="Linked on the entry page. Needed for the sharing box."
            type="url"
            value={d.sponsorPrivacyUrl}
            invalid={!!errorOf('sponsorPrivacyUrl')}
            error={errorOf('sponsorPrivacyUrl')}
            onInput={(e) => setD({ ...d, sponsorPrivacyUrl: inputValue(e) })}
          />
          <TextField
            label="Sharing with the sponsor: purpose (optional)"
            hint="Entrants read it in the box: “… have my name and email to …”. Used only if sharing is approved when entries open."
            value={d.sharePurpose}
            invalid={!!errorOf('sharePurpose')}
            error={errorOf('sharePurpose')}
            onInput={(e) => setD({ ...d, sharePurpose: inputValue(e) })}
          />
          {d.questions.map((q, i) => (
            <fieldset key={i} class={cardClass('outline', 'sm', 'gap-3')}>
              <legend class="px-1 text-compact font-bold">Question {i + 1}</legend>
              <TextField
                label="Question"
                value={q.label}
                maxLength={200}
                invalid={!!errorOf(`questions.${i}`)}
                error={errorOf(`questions.${i}`)}
                onInput={(e) => setQ(i, { label: inputValue(e) })}
              />
              <ChipGroup
                label={`Answer for question ${i + 1}`}
                value={q.kind}
                onChange={(kind) => setQ(i, { kind })}
                options={(['single', 'multi', 'text'] as const).map((k) => ({ value: k, label: KIND_LABEL[k] }))}
              />
              {q.kind !== 'text' && <TextArea label="Options, one per line" hint="2 to 8." rows={4} value={q.options} onInput={(e) => setQ(i, { options: inputValue(e) })} />}
              {q.kind === 'text' && <p class="m-0 text-compact text-ink-2">Up to 200 characters. Entrants may type anything: ask only what the purpose needs.</p>}
              <div>
                <Button variant="plain" onClick={() => setD({ ...d, questions: d.questions.filter((_, j) => j !== i) })}>
                  Remove question {i + 1}
                </Button>
              </div>
            </fieldset>
          ))}
          {d.questions.length < MAX_QUESTIONS && (
            <div>
              <Button variant="secondary" onClick={() => setD({ ...d, questions: [...d.questions, { label: '', kind: 'single', options: '' }] })}>
                Add a question
              </Button>
            </div>
          )}
          <p class="m-0 text-compact text-ink-2">Every question is optional for entrants and never changes the draw. Answers are erased with the entries.</p>
          {error && !error.field?.startsWith('questions') && !['sponsorPrivacyUrl', 'sharePurpose'].includes(error.field ?? '') && <Notice kind="error">{error.message}</Notice>}
          {error?.field === 'questions' && <Notice kind="error">{error.message}</Notice>}
          <div class="flex flex-wrap gap-3">
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save entry page'}
            </Button>
            <Button variant="secondary" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {!editing && error && <Notice kind="error">{error.message}</Notice>}
      {done && <Notice kind="done">{done}</Notice>}
      {preview && (
        <section aria-label="Preview of the entry page" class={cardClass('outline', 'md', 'gap-4')}>
          <p class="m-0 text-compact font-bold">Preview. Nothing is sent from here.</p>
          {preview.notes.map((n) => (
            <p key={n} class="m-0 text-compact text-ink-2">
              {n}
            </p>
          ))}
          <RaffleEntry contactEmail="" preview={preview.view} />
        </section>
      )}
    </div>
  );
}
