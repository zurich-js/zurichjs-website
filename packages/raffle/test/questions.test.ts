import { describe, expect, it } from 'vitest';
import { answerSummary, memoryRaffleStore, parseAnswers, parseQuestions, RaffleRuleError, type Question } from '../src/index.ts';

const board = { kind: 'board', id: 'admin' } as const;

describe('raffle questions', () => {
  it('numbers the questions, trims them and refuses what entrants could not answer', () => {
    const ok = parseQuestions([
      { label: '  Your   role ', kind: 'choice', options: [' Frontend ', '', 'Backend'], required: true },
      { label: 'Anything else?', kind: 'text', options: ['ignored'] },
    ]);
    expect(ok).toEqual({
      ok: true,
      value: [
        { id: 'q1', label: 'Your role', kind: 'choice', options: ['Frontend', 'Backend'], required: true },
        { id: 'q2', label: 'Anything else?', kind: 'text', options: [], required: false },
      ],
    });
    expect(parseQuestions([])).toEqual({ ok: true, value: [] });
    expect(parseQuestions('nope')).toMatchObject({ ok: false });
    expect(parseQuestions(Array.from({ length: 6 }, () => ({ label: 'x', kind: 'text' })))).toMatchObject({ ok: false });
    expect(parseQuestions([{ label: '', kind: 'text' }])).toMatchObject({ ok: false, index: 0 });
    expect(parseQuestions([{ label: 'x'.repeat(201), kind: 'text' }])).toMatchObject({ ok: false, index: 0 });
    expect(parseQuestions([{ label: 'x', kind: 'radio' }])).toMatchObject({ ok: false, index: 0 });
    expect(
      parseQuestions([
        { label: 'x', kind: 'text' },
        { label: 'y', kind: 'choice', options: ['a'] },
      ]),
    ).toMatchObject({ ok: false, index: 1 });
    expect(parseQuestions([{ label: 'y', kind: 'choice', options: ['a', 'A'] }])).toMatchObject({ ok: false });
    expect(parseQuestions([{ label: 'y', kind: 'choice', options: Array.from({ length: 9 }, (_, i) => `o${i}`) }])).toMatchObject({ ok: false });
  });

  const qs: Question[] = [
    { id: 'q1', label: 'Role', kind: 'choice', options: ['Frontend', 'Backend'], required: true },
    { id: 'q2', label: 'Note', kind: 'text', options: [], required: false },
  ];

  it('checks answers against the questions', () => {
    expect(parseAnswers(qs, { q1: 'Backend', q2: '  hi  there ', q3: 'dropped' })).toEqual({ ok: true, value: { q1: 'Backend', q2: 'hi there' } });
    expect(parseAnswers(qs, { q1: 'Backend', q2: '   ' })).toEqual({ ok: true, value: { q1: 'Backend' } });
    expect(parseAnswers(qs, {})).toMatchObject({ ok: false, field: 'answer-q1' });
    expect(parseAnswers(qs, { q1: 'Design' })).toMatchObject({ ok: false, field: 'answer-q1' });
    expect(parseAnswers(qs, { q1: 'Backend', q2: 'x'.repeat(501) })).toMatchObject({ ok: false, field: 'answer-q2' });
    expect(parseAnswers(qs, { q1: 7 })).toMatchObject({ ok: false });
    expect(parseAnswers([], 'anything')).toEqual({ ok: true, value: {} });
  });

  it('summarises answers without saying who gave them', () => {
    expect(answerSummary(qs, [{ q1: 'Frontend', q2: 'zebra' }, { q1: 'Frontend', q2: 'apple' }, {}])).toEqual([
      {
        id: 'q1',
        label: 'Role',
        kind: 'choice',
        answered: 2,
        unanswered: 1,
        options: [
          { option: 'Frontend', count: 2 },
          { option: 'Backend', count: 0 },
        ],
        texts: [],
      },
      { id: 'q2', label: 'Note', kind: 'text', answered: 2, unanswered: 1, options: [], texts: ['apple', 'zebra'] },
    ]);
  });

  it('lets the board change them only before entries open and while the raffle can still open', async () => {
    const store = memoryRaffleStore();
    const r = await store.create(
      { sponsorId: 's', eventId: 'e', eventTitle: 'Meetup', eventDate: '2027-01-01', prize: 'Prize', quantity: 1, budgetMinor: 100, fulfilment: 'zurichjs' },
      board,
    );
    expect((await store.setQuestions(r.id, qs, board)).questions).toEqual(qs);
    await store.moveStage(r.id, { from: 'proposed', to: 'declined', actor: board, reason: 'No' });
    await expect(store.setQuestions(r.id, [], board)).rejects.toBeInstanceOf(RaffleRuleError);
  });
});
