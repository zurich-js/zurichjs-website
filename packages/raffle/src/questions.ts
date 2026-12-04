/**
 * The questions a raffle's entry form asks besides the name and email, and the answers to them
 * (docs/domains/sponsorship/raffles.md, "Questions"). The board sets them before entries open;
 * opening freezes them. Answers stay with ZurichJS: the board sees them, the sponsor does not.
 */
import type { Answers, Question } from './types.ts';

export const MAX_QUESTIONS = 5;
export const MAX_LABEL = 200;
export const MAX_OPTION = 80;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 8;
export const MAX_ANSWER = 500;

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '').slice(0, max + 1);

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string; index?: number };

/**
 * The board's questions, checked and given their ids (q1, q2, … in order). Labels and options are
 * trimmed; a label or option over its limit, an empty one, or a repeated option is refused.
 */
export function parseQuestions(input: unknown): Parsed<Question[]> {
  if (!Array.isArray(input)) return { ok: false, error: 'Send the questions as a list.' };
  if (input.length > MAX_QUESTIONS) return { ok: false, error: `Ask at most ${MAX_QUESTIONS} questions.` };
  const out: Question[] = [];
  for (const [index, raw] of input.entries()) {
    const q = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const label = clean(q.label, MAX_LABEL);
    if (!label) return { ok: false, index, error: `Question ${index + 1} needs a text.` };
    if (label.length > MAX_LABEL) return { ok: false, index, error: `Question ${index + 1} is longer than ${MAX_LABEL} characters.` };
    if (q.kind !== 'text' && q.kind !== 'choice') return { ok: false, index, error: `Choose whether question ${index + 1} is a free answer or a choice.` };
    let options: string[] = [];
    if (q.kind === 'choice') {
      options = (Array.isArray(q.options) ? q.options : []).map((o) => clean(o, MAX_OPTION)).filter(Boolean);
      if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS)
        return { ok: false, index, error: `Question ${index + 1} needs ${MIN_OPTIONS} to ${MAX_OPTIONS} options, one per line.` };
      if (options.some((o) => o.length > MAX_OPTION)) return { ok: false, index, error: `Keep each option of question ${index + 1} under ${MAX_OPTION} characters.` };
      if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) return { ok: false, index, error: `Question ${index + 1} has the same option twice.` };
    }
    out.push({ id: `q${index + 1}`, label, kind: q.kind, options, required: q.required === true });
  }
  return { ok: true, value: out };
}

/**
 * An entrant's answers, checked against the raffle's questions. Unknown keys are dropped, an empty
 * optional answer is left out, a required one must be there, and a choice must be one of its options.
 */
export function parseAnswers(questions: readonly Question[], input: unknown): { ok: true; value: Answers } | { ok: false; error: string; field: string } {
  const given = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const value: Answers = {};
  for (const q of questions) {
    const field = `answer-${q.id}`;
    const a = typeof given[q.id] === 'string' ? (given[q.id] as string).replace(/\s+/g, ' ').trim() : '';
    if (!a) {
      if (q.required) return { ok: false, field, error: q.kind === 'choice' ? 'Choose an answer.' : 'Answer this question.' };
      continue;
    }
    if (q.kind === 'choice' && !q.options.includes(a)) return { ok: false, field, error: 'Choose one of the options.' };
    if (a.length > MAX_ANSWER) return { ok: false, field, error: `Keep the answer under ${MAX_ANSWER} characters.` };
    value[q.id] = a;
  }
  return { ok: true, value };
}

/**
 * The board's summary of the answers: per choice question, how many chose each option; per text
 * question, the answers themselves, sorted so their order says nothing about who gave them. Erased entries (empty answers) count as unanswered.
 */
export function answerSummary(questions: readonly Question[], answers: readonly Answers[]) {
  return questions.map((q) => {
    const given = answers.map((a) => a[q.id]).filter((a): a is string => typeof a === 'string' && a !== '');
    return {
      id: q.id,
      label: q.label,
      kind: q.kind,
      answered: given.length,
      unanswered: answers.length - given.length,
      options: q.kind === 'choice' ? q.options.map((option) => ({ option, count: given.filter((a) => a === option).length })) : [],
      texts: q.kind === 'text' ? [...given].sort((x, y) => x.localeCompare(y)) : [],
    };
  });
}

export type AnswerSummary = ReturnType<typeof answerSummary>;
