/**
 * Raffle questions on Postgres (apps/web/database/migrations/20261204100000_raffle_questions.sql):
 * the board sets them until entries open, the database refuses a change after, answers are stored
 * with the entry, and erasing the entries empties them.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RaffleRuleError } from '@zurichjs/raffle';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startPg } from '../../../packages/membership/test/pg.ts';
import { membershipDb } from '../src/server/membership-db.ts';
import { raffleStore } from '../src/server/raffle.ts';

const db = startPg();
const env = { MEMBERSHIP_DB_URL: db ? `postgresql://postgres@localhost/postgres?host=${encodeURIComponent(db.connection.host)}` : undefined };
const board = { kind: 'board', id: 'fixture' } as const;
beforeAll(() => {
  if (!db) return;
  const migrations = join(import.meta.dirname, '../database/migrations');
  for (const f of readdirSync(migrations).sort()) db.sql(readFileSync(join(migrations, f), 'utf8'));
});
afterAll(async () => {
  if (db) {
    await membershipDb(env).end();
    db.stop();
  }
});

it.skipIf(!db)('keeps the questions until entries open, then freezes them, and erases the answers with the entries', async () => {
  const sid = db!.sql("insert into sponsors(company_name,tier,cycle,payment_mode,status,source) values('Fixture','builder','yearly','card','active','invited') returning id");
  const cid = db!.sql(`insert into sponsor_contacts(sponsor_id,email,name,role) values('${sid}','fixture@example.invalid','Fixture','primary') returning id`);
  const raffles = raffleStore(env);
  const r = await raffles.create(
    { sponsorId: sid, eventId: 'host', eventTitle: 'Fixture', eventDate: '2027-01-01', prize: 'Fixture', quantity: 1, budgetMinor: 30000, fulfilment: 'in_kind' },
    board,
  );
  expect(r.questions).toEqual([]);
  const questions = [
    { id: 'q1', label: 'Role', kind: 'choice' as const, options: ['Frontend', 'Backend'], required: true },
    { id: 'q2', label: 'Note', kind: 'text' as const, options: [], required: false },
  ];
  expect((await raffles.setQuestions(r.id, questions, board)).questions).toEqual(questions);
  await raffles.offer(r.id, { from: 'proposed', amountMinor: null, quoteId: null, termsVersion: 'mock-1', actor: board });
  await raffles.accept(r.id, { contactId: cid, version: 'mock-1', actor: { kind: 'sponsor', id: 'fixture' } });
  await raffles.setFunding(r.id, { from: 'unpaid', to: 'in_kind', actor: board });
  await raffles.moveStage(r.id, { from: 'offered', to: 'ready', actor: board });
  expect((await raffles.events(r.id)).map((e) => e.type)).toContain('questions_set');

  await raffles.openEntries(r.id, { rulesVersion: 'rules-1', rulesUrl: 'https://zurichjs.com/raffle/rules', closesAt: '2026-12-31T22:00:00Z', actor: board, retentionDays: 90 });
  await expect(raffles.setQuestions(r.id, [], board)).rejects.toBeInstanceOf(RaffleRuleError);
  expect(db!.fails(`update raffles set questions='[]'::jsonb where id='${r.id}'`)).toMatch(/questions are frozen/);
  expect(db!.fails(`update raffles set questions='[{},{},{},{},{},{}]'::jsonb, opened_at=null where id='${r.id}'`)).toMatch(/frozen|check/);

  const { entry } = await raffles.addEntry(
    r.id,
    { name: 'Kim', email: 'kim@example.com', claimCode: 'ABCDEF', tokenHash: 'a'.repeat(64), answers: { q1: 'Frontend', q2: 'Hi' } },
    new Date('2026-12-01T10:00:00Z'),
  );
  expect(entry.answers).toEqual({ q1: 'Frontend', q2: 'Hi' });
  expect((await raffles.entries(r.id))[0]!.answers).toEqual({ q1: 'Frontend', q2: 'Hi' });

  await raffles.eraseEntries(r.id, board);
  expect((await raffles.entries(r.id))[0]!.answers).toEqual({});
});
