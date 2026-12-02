import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPg, type Pg } from '../../membership/test/pg.ts';
import { RaffleRuleError, answerLines, memoryRaffleStore, parseAnswers, parseQuestions, postgresRaffleStore, type Question, type RaffleStore } from '../src/index.ts';

const board = { kind: 'board', id: 'admin' } as const;
const sponsorActor = { kind: 'sponsor', id: 'u-ana' } as const;
const T0 = new Date(Math.floor(Date.now() / 60_000) * 60_000);
const MEETUP = new Date(T0.getTime() + 8 * 86_400_000);
const hex = (n: number) => n.toString(16).padStart(64, '0');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

const QUESTIONS = parseQuestions([
  { label: 'Do you use Sentry at work?', kind: 'single', options: ['Yes', 'No', 'Not yet'] },
  { label: 'Which do you use?', kind: 'multi', options: ['Errors', 'Tracing', 'Replay'] },
  { label: 'What would you like to hear about?', kind: 'text' },
]);

describe('questions', () => {
  it('accepts up to three questions with ids by position, and refuses anything malformed', () => {
    expect(QUESTIONS.ok && QUESTIONS.value.map((q) => [q.id, q.kind, q.options.length])).toEqual([
      ['q1', 'single', 3],
      ['q2', 'multi', 3],
      ['q3', 'text', 0],
    ]);
    expect(parseQuestions(undefined)).toEqual({ ok: true, value: [] });
    expect(parseQuestions([{ label: 'Q?', kind: 'text' }])).toMatchObject({ ok: false, field: 'questions.0' });
    expect(parseQuestions([{ label: 'Pick one', kind: 'single', options: ['Only'] }])).toMatchObject({ ok: false });
    expect(parseQuestions([{ label: 'Pick one', kind: 'single', options: ['A', 'a'] }])).toMatchObject({ ok: false, error: expect.stringMatching(/repeat/) });
    expect(parseQuestions([{ label: 'Pick one', kind: 'date' }])).toMatchObject({ ok: false });
    expect(parseQuestions(Array.from({ length: 4 }, () => ({ label: 'What now?', kind: 'text' })))).toMatchObject({ ok: false, field: 'questions' });
  });

  it('keeps answers optional and only what was asked', () => {
    const qs = (QUESTIONS as { value: Question[] }).value;
    expect(parseAnswers(qs, undefined)).toEqual({ ok: true, value: {} });
    expect(parseAnswers(qs, { q1: '', q2: [], q3: '   ' })).toEqual({ ok: true, value: {} });
    expect(parseAnswers(qs, { q1: 'Yes', q2: ['Replay', 'Errors', 'Errors'], q3: ' More  on tracing ' })).toEqual({
      ok: true,
      value: { q1: 'Yes', q2: ['Errors', 'Replay'], q3: 'More on tracing' },
    });
    expect(parseAnswers(qs, { q9: 'x' })).toMatchObject({ ok: false });
    expect(parseAnswers(qs, { q1: 'Maybe' })).toMatchObject({ ok: false, field: 'answers.q1' });
    expect(parseAnswers(qs, { q2: 'Errors' })).toMatchObject({ ok: false });
    expect(parseAnswers(qs, { q3: 'x'.repeat(201) })).toMatchObject({ ok: false });
    expect(parseAnswers(qs, ['Yes'])).toMatchObject({ ok: false });
    expect(answerLines(qs, { q2: ['Errors', 'Replay'] })).toEqual([{ question: 'Which do you use?', answer: 'Errors, Replay' }]);
  });
});

async function readyRaffle(store: RaffleStore, sponsorId: string, contactId: string) {
  const r = await store.create(
    {
      sponsorId,
      eventId: 'event-dec',
      eventTitle: 'December',
      eventDate: MEETUP.toISOString().slice(0, 10),
      prize: 'Keyboard',
      quantity: 1,
      budgetMinor: 50_000,
      fulfilment: 'zurichjs',
    },
    sponsorActor,
  );
  await store.offer(r.id, { from: 'proposed', amountMinor: 50_000, quoteId: null, termsVersion: 't-1', actor: board });
  await store.accept(r.id, { version: 't-1', contactId, actor: sponsorActor });
  await store.setFunding(r.id, { from: 'unpaid', to: 'paid', actor: board });
  return store.moveStage(r.id, { from: 'offered', to: 'ready', actor: board });
}

async function entryPageRules(store: RaffleStore, sponsorId: string, contactId: string) {
  const qs = (QUESTIONS as { value: Question[] }).value;
  const ready = await readyRaffle(store, sponsorId, contactId);
  expect(ready).toMatchObject({ sponsorRole: 'supported', sponsorPrivacyUrl: null, questions: [], plannedSharePurpose: null });
  const page = {
    sponsorRole: 'on_behalf',
    sponsorPrivacyUrl: 'https://sentry.example/privacy',
    questions: qs,
    plannedSharePurpose: 'send you news about Sentry for JavaScript',
  } as const;
  const set = await store.setEntryPage(ready.id, { ...page, actor: board });
  expect(set).toMatchObject({ ...page, questions: qs });
  const r = await store.openEntries(ready.id, {
    rulesVersion: 'rules-1',
    rulesUrl: 'https://zurichjs.com/raffle/rules',
    closesAt: MEETUP.toISOString(),
    actor: board,
    sharing: { purpose: page.plannedSharePurpose, privacyUrl: page.sponsorPrivacyUrl, version: 'share-1', noticeUrl: 'https://example.test/policy' },
  });
  // Opening freezes the entry page.
  await expect(store.setEntryPage(r.id, { ...page, questions: [], actor: board })).rejects.toBeInstanceOf(RaffleRuleError);

  const add = (i: number, answers: Record<string, string | string[]>) =>
    store.addEntry(r.id, { name: `P${i}`, email: `p${i}@x.ch`, claimCode: `ABCDE${'2345'[i]}`, tokenHash: hex(300 + i), answers }, at(i + 2));
  const a = (await add(0, { q1: 'Yes', q3: 'Tracing please' })).entry;
  const b = (await add(1, {})).entry;
  expect(a.answers).toEqual({ q1: 'Yes', q3: 'Tracing please' });
  expect(b.answers).toEqual({});
  await store.giveConsent(a.id, { verified: true, at: at(10) });
  await store.giveConsent(b.id, { verified: true, at: at(10) });

  // A release carries answers only when it includes them.
  const without = await store.createShare(r.id, { recipientContactId: contactId, fields: ['email'], entryIds: [a.id], expiresAt: at(600).toISOString(), actor: board });
  expect((await store.readShare(without.id, sponsorActor, at(20))).rows).toEqual([{ id: a.id, name: '', email: 'p0@x.ch', answers: {} }]);
  const withAnswers = await store.createShare(r.id, {
    recipientContactId: contactId,
    fields: ['name', 'answers'],
    entryIds: [a.id, b.id],
    expiresAt: at(600).toISOString(),
    actor: board,
  });
  expect((await store.readShare(withAnswers.id, sponsorActor, at(21))).rows).toEqual([
    { id: a.id, name: 'P0', email: '', answers: { q1: 'Yes', q3: 'Tracing please' } },
    { id: b.id, name: 'P1', email: '', answers: {} },
  ]);
  // Withdrawn: the answers go with the row.
  await store.withdrawConsent(a.id, at(22));
  expect((await store.readShare(withAnswers.id, sponsorActor, at(23))).rows.map((x) => x.id)).toEqual([b.id]);

  // The audit log never holds answers, names or emails.
  const log = JSON.stringify(await store.events(r.id));
  expect(log).toContain('entry_page_set');
  expect(log).not.toMatch(/Tracing please|p0@x\.ch|"P0"/);

  // Retention erases answers with names and emails.
  expect(await store.eraseEntries(r.id, board)).toBe(2);
  expect((await store.entries(r.id)).map((e) => e.answers)).toEqual([{}, {}]);

  // A cancelled raffle's entry page cannot change.
  const other = await readyRaffle(store, sponsorId, contactId);
  await store.moveStage(other.id, { from: 'ready', to: 'cancelled', actor: board, reason: 'No' });
  await expect(store.setEntryPage(other.id, { ...page, actor: board })).rejects.toBeInstanceOf(RaffleRuleError);
  return r.id;
}

describe('the entry page in memory', () => {
  it('is set before opening, frozen by it, and its answers travel only in a release that includes them', async () => {
    await entryPageRules(memoryRaffleStore({ now: () => T0 }), 's_1', 'c_1');
  });
});

const migrations = join(import.meta.dirname, '../../../apps/web/database/migrations');
const db = startPg();
const d = db ? describe : describe.skip;

d('the entry page on Postgres', () => {
  const pgdb = db as Pg;
  let pool: pg.Pool;
  beforeAll(() => {
    for (const f of readdirSync(migrations).sort()) pgdb.sql(readFileSync(join(migrations, f), 'utf8'));
    pool = new pg.Pool({ ...pgdb.connection, max: 2 });
  });
  afterAll(async () => {
    await pool?.end();
    pgdb.stop();
  });

  it('runs the same, and the database refuses a changed entry page after opening', async () => {
    const sponsorId = pgdb
      .sql(`insert into sponsors (company_name, tier, cycle, payment_mode, status, source) values ('Sentry', 'builder', 'yearly', 'card', 'active', 'invited') returning id`)
      .trim();
    pgdb.sql(`insert into "user"(id,name,email,"emailVerified") values ('u-ana','Ana','ana@sentry.example',true)`);
    const contactId = pgdb
      .sql(`insert into sponsor_contacts (sponsor_id, email, name, role,user_id) values ('${sponsorId}', 'ana@sentry.example', 'Ana', 'primary','u-ana') returning id`)
      .trim();
    const id = await entryPageRules(postgresRaffleStore(pool), sponsorId, contactId);
    expect(pgdb.fails(`update raffles set questions = '[]' where id = '${id}'`)).toMatch(/frozen/);
    expect(pgdb.fails(`update raffles set sponsor_role = 'supported' where id = '${id}'`)).toMatch(/frozen/);
    expect(pgdb.fails(`update raffles set sponsor_role = 'owner' where opened_at is null`)).toMatch(/check/);
    expect(pgdb.fails(`update raffle_shares set fields = array['phone'] where raffle_id = '${id}'`)).toMatch(/check/);
  });
});
