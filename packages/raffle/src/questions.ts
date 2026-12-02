/**
 * The questions a raffle asks on its entry page (docs/domains/sponsorship/raffles.md, "Questions").
 * The board sets them before entries open; opening freezes them. Every question is optional for the
 * entrant, and the draw never reads an answer: entering and winning never depend on one. Answers are
 * kept with the entry, erased with it, and reach the sponsor only inside a release the entrant agreed to.
 * Pure: the store keeps what these functions accept.
 */

/** `single`: one option · `multi`: any options · `text`: a short free answer. */
export type QuestionKind = 'single' | 'multi' | 'text';

export interface Question {
  /** Stable within the raffle: `q1`, `q2`, `q3`. */
  id: string;
  label: string;
  kind: QuestionKind;
  /** Two to eight for a choice question; none for text. */
  options: string[];
}

/** One answer per question the entrant answered: an option, several options, or text. */
export type Answers = Record<string, string | string[]>;

export const QUESTION_LIMITS = { questions: 3, label: 200, options: 8, option: 80, text: 200 } as const;

type Result<T> = { ok: true; value: T } | { ok: false; error: string; field: string };

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '').slice(0, max + 1);

/** The board's questions, as sent from the admin form. Ids are given by position. */
export function parseQuestions(input: unknown): Result<Question[]> {
  if (input === undefined || input === null) return { ok: true, value: [] };
  if (!Array.isArray(input)) return { ok: false, error: 'Send the questions as a list.', field: 'questions' };
  if (input.length > QUESTION_LIMITS.questions) return { ok: false, error: `Ask at most ${QUESTION_LIMITS.questions} questions.`, field: 'questions' };
  const out: Question[] = [];
  for (const [i, raw] of input.entries()) {
    const q = (raw ?? {}) as Record<string, unknown>;
    const field = `questions.${i}`;
    const label = clean(q.label, QUESTION_LIMITS.label);
    if (label.length < 3 || label.length > QUESTION_LIMITS.label) return { ok: false, error: `Question ${i + 1}: write it in 3 to ${QUESTION_LIMITS.label} characters.`, field };
    const kind = q.kind;
    if (kind !== 'single' && kind !== 'multi' && kind !== 'text') return { ok: false, error: `Question ${i + 1}: choose one answer, several, or text.`, field };
    let options: string[] = [];
    if (kind !== 'text') {
      const list = Array.isArray(q.options) ? q.options.map((o) => clean(o, QUESTION_LIMITS.option)).filter(Boolean) : [];
      if (list.length < 2 || list.length > QUESTION_LIMITS.options) return { ok: false, error: `Question ${i + 1}: give 2 to ${QUESTION_LIMITS.options} options.`, field };
      if (list.some((o) => o.length > QUESTION_LIMITS.option)) return { ok: false, error: `Question ${i + 1}: keep each option to ${QUESTION_LIMITS.option} characters.`, field };
      if (new Set(list.map((o) => o.toLowerCase())).size !== list.length) return { ok: false, error: `Question ${i + 1}: the options repeat.`, field };
      options = list;
    }
    out.push({ id: `q${i + 1}`, label, kind, options });
  }
  return { ok: true, value: out };
}

/**
 * An entrant's answers to the raffle's frozen questions. Everything is optional: a missing or empty
 * answer is left out. An answer to an unknown question, or an option the question does not have, is
 * refused, so nothing but what the board asked can be stored.
 */
export function parseAnswers(questions: readonly Question[], input: unknown): Result<Answers> {
  if (input === undefined || input === null) return { ok: true, value: {} };
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Send the answers as an object.', field: 'answers' };
  const byId = new Map(questions.map((q) => [q.id, q]));
  const out: Answers = {};
  for (const [id, raw] of Object.entries(input as Record<string, unknown>)) {
    const q = byId.get(id);
    if (!q) return { ok: false, error: 'This raffle does not ask that question.', field: 'answers' };
    const field = `answers.${id}`;
    if (q.kind === 'text') {
      const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
      if (text.length > QUESTION_LIMITS.text) return { ok: false, error: `Keep your answer to ${QUESTION_LIMITS.text} characters.`, field };
      if (text) out[id] = text;
    } else if (q.kind === 'single') {
      if (raw === '' || raw === null) continue;
      if (typeof raw !== 'string' || !q.options.includes(raw)) return { ok: false, error: 'Choose one of the options.', field };
      out[id] = raw;
    } else {
      if (!Array.isArray(raw)) return { ok: false, error: 'Choose from the options.', field };
      const picked = [...new Set(raw)];
      if (picked.some((o) => typeof o !== 'string' || !q.options.includes(o))) return { ok: false, error: 'Choose from the options.', field };
      if (picked.length) out[id] = q.options.filter((o) => picked.includes(o));
    }
  }
  return { ok: true, value: out };
}

/** Answers as a reader sees them, in question order: "Question: answer". Empty when none. */
export function answerLines(questions: readonly Question[], answers: Answers): { question: string; answer: string }[] {
  return questions.filter((q) => answers[q.id] !== undefined).map((q) => ({ question: q.label, answer: [answers[q.id]!].flat().join(', ') }));
}
