/** An event's own questions, asked of everyone who gets a ticket. */
import { SelectField, TextArea, TextField } from '@zurichjs/design/islands/Field';
import type { Answer, Question } from '~/lib/tickets';
import { optional } from '../forms/shared.tsx';

/** What someone typed or picked, by question. Yes and no are the words. */
export type Draft = Record<string, string>;

const YES = 'Yes';
const NO = 'No';

export const toDraft = (answers: Answer[]): Draft => Object.fromEntries(answers.map((a) => [a.questionId, typeof a.value === 'boolean' ? (a.value ? YES : NO) : a.value]));

/** The answers to send: an empty one is left out. */
export const toAnswers = (questions: Question[], draft: Draft): Answer[] =>
  questions.flatMap((q) => {
    const value = draft[q.id]?.trim();
    return value ? [{ questionId: q.id, value: q.kind === 'yes_no' ? value === YES : value }] : [];
  });

export const unanswered = (questions: Question[], draft: Draft) => questions.filter((q) => q.required && !draft[q.id]?.trim());

/** Longer answers than this get a box of several lines. */
const ONE_LINE = 200;

export function Questions({ questions, draft, onChange, tried, prefix }: { questions: Question[]; draft: Draft; onChange: (d: Draft) => void; tried: boolean; prefix: string }) {
  return (
    <>
      {questions.map((q) => {
        const bad = tried && q.required && !draft[q.id]?.trim();
        const shared = {
          label: q.required ? q.label : optional(q.label),
          name: `${prefix}-${q.id}`,
          required: q.required,
          value: draft[q.id] ?? '',
          invalid: bad,
          error: bad ? 'Answer this question.' : '',
        };
        const set = (value: string) => onChange({ ...draft, [q.id]: value });
        if (q.kind === 'text')
          return (q.maxLength ?? 0) > ONE_LINE ? (
            <TextArea key={q.id} {...shared} rows={3} maxLength={q.maxLength ?? undefined} onInput={(e) => set(e.currentTarget.value)} />
          ) : (
            <TextField key={q.id} {...shared} maxLength={q.maxLength ?? undefined} onInput={(e) => set(e.currentTarget.value)} />
          );
        return (
          <SelectField key={q.id} {...shared} onChange={(e) => set(e.currentTarget.value)}>
            <option value="">{q.required ? 'Choose an answer' : 'No answer'}</option>
            {(q.kind === 'yes_no' ? [YES, NO] : (q.options ?? [])).map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </SelectField>
        );
      })}
    </>
  );
}
