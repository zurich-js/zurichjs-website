/**
 * Migrating a member who pays by cash or bank transfer from Slack: the form's checks, the preview,
 * and what Migrate records and sends. The signed endpoint is in slack-interactivity.test.ts.
 */
import { memoryStore, type MemberStore, type NewMember } from '@zurichjs/membership';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toAck } from '../../../tools/slack-dev.mjs';
import { manualTerm } from '../src/lib/membership.ts';
import { MemberCards, membershipTools } from '../src/server/membership-agent.ts';
import { recordManualPayment } from '../src/server/membership-manual.ts';
import { handleMigrationSubmission, type MigrationDeps, type SubmissionResult, type ViewSubmission } from '../src/server/membership-migration.ts';

const NADJA = 'U08NAFH955M';
const thread = { channel: 'CAGENT', threadTs: '1.0' };
const env = { RESEND_API_KEY: 're_test', SLACK_AGENT_CHANNEL_ID: 'CAGENT', SLACK_MEMBERSHIP_APPROVER_IDS: NADJA };
const board = { kind: 'board', id: 'admin' } as const;
const ada: NewMember = {
  kind: 'person',
  name: 'Ada Lovelace',
  organisationName: null,
  email: 'ada@example.com',
  level: 'supporter',
  cycle: 'yearly',
  category: 'passive',
  status: 'pending',
  source: 'self_serve',
  joinedAt: null,
  paidUntil: null,
  paymentMode: 'automatic',
  notes: null,
};

function world(store: MemberStore = memoryStore()) {
  const emails: { to: string[]; subject: string; text: string }[] = [];
  const replies: string[] = [];
  const notes: string[] = [];
  const mail = { down: false };
  const deps: MigrationDeps = {
    env,
    store: () => store,
    origin: 'https://zurichjs.com',
    now: () => new Date('2026-12-22T10:00:00Z'),
    log: () => {},
    signature: async () => null,
    fetch: (async (_url: string, init: RequestInit) => {
      if (mail.down) return new Response('{"message":"down"}', { status: 500 });
      emails.push(JSON.parse(String(init.body)));
      return new Response('{"id":"e"}');
    }) as unknown as typeof fetch,
    slack: {
      post: async (text) => (notes.push(text), '1'),
      update: async () => {},
      reply: async (_channel, _thread, text) => void replies.push(text),
      ephemeral: async () => {},
      openView: async () => {},
    },
  };
  return { store, deps, emails, replies, notes, mail };
}

/** The form as Slack submits it. */
const form = (over: Record<string, string> = {}, user = NADJA): ViewSubmission => {
  const f = { kind: 'person', name: 'Ada Lovelace', email: 'Ada@Example.com', level: 'supporter', cycle: 'yearly', startDay: '2026-03-15', sendEmail: 'yes', ...over };
  const element = (k: string, v: string) =>
    ['startDay', 'joinedAt'].includes(k) ? { selected_date: v } : ['kind', 'level', 'cycle', 'sendEmail'].includes(k) ? { selected_option: { value: v } } : { value: v };
  return {
    user,
    callbackId: 'member_migration_form',
    metadata: JSON.stringify(thread),
    values: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { value: element(k, v) }])),
  };
};

interface View {
  callback_id: string;
  private_metadata: string;
  submit: { text: string };
}
function preview(r: SubmissionResult): View {
  if (r.answer.response_action !== 'push') throw new Error(`no preview: ${JSON.stringify(r.answer)}`);
  return r.answer.view as View;
}
const press = (view: View, user = NADJA): ViewSubmission => ({ user, callbackId: view.callback_id, metadata: view.private_metadata, values: {} });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('migrating a member from Slack', () => {
  it('shows the exact dates, the charge and the email, and records nothing before Migrate', async () => {
    const w = world();
    const view = preview(await handleMigrationSubmission(form(), w.deps));
    const text = JSON.stringify(view);
    expect(text).toContain('15th March 2026 to 14th March 2027');
    expect(text).toContain('CHF 250 a year on 15th March 2027');
    expect(text).toContain('Your ZurichJS membership is now online');
    expect(view.submit.text).toBe('Migrate and email');
    expect(await w.store.byEmail('ada@example.com')).toBeNull();
    expect(w.emails).toEqual([]);
  });

  it('records them for the exact term, emails the certificate and says so in the thread without the email address', async () => {
    const w = world();
    const submission = press(preview(await handleMigrationSubmission(form({ joinedAt: '2025-05-23' }), w.deps)));
    const { answer, work } = await handleMigrationSubmission(submission, w.deps);
    expect(answer).toEqual({ response_action: 'clear' });
    await work!();
    const m = (await w.store.byEmail('ada@example.com'))!;
    expect(m).toMatchObject({ status: 'imported_manual', paymentMode: 'manual', paidUntil: '2027-03-15', joinedAt: '2025-05-23' });
    expect(await w.store.certificates(m.id)).toEqual([expect.objectContaining({ periodStart: '2026-03-15', periodEnd: '2027-03-15' })]);
    expect((await w.store.events(m.id)).some((e) => JSON.stringify(e).includes(NADJA))).toBe(true);
    expect(w.emails.map((e) => e.to).flat()).toEqual(['ada@example.com']);
    expect(w.replies).toEqual([expect.stringMatching(/was migrated by <@U08NAFH955M>: 15th March 2026 to 14th March 2027.*They were emailed/)]);
    expect(w.replies[0]).not.toContain('ada@example.com');

    await (
      await handleMigrationSubmission(submission, w.deps)
    ).work!();
    expect(await w.store.certificates(m.id)).toHaveLength(1);
    expect(w.emails).toHaveLength(1);
    expect(w.replies[1]).toContain('Nothing changed');
  });

  it('sends no email when told not to', async () => {
    const w = world();
    const view = preview(await handleMigrationSubmission(form({ sendEmail: 'no' }), w.deps));
    expect(view.submit.text).toBe('Migrate only');
    await (
      await handleMigrationSubmission(press(view), w.deps)
    ).work!();
    expect((await w.store.byEmail('ada@example.com'))?.status).toBe('imported_manual');
    expect(w.emails).toEqual([]);
    expect(w.replies[0]).toContain('No email was sent');
  });

  it('says when the email did not go out', async () => {
    const w = world();
    w.mail.down = true;
    const view = preview(await handleMigrationSubmission(form(), w.deps));
    await (
      await handleMigrationSubmission(press(view), w.deps)
    ).work!();
    expect((await w.store.byEmail('ada@example.com'))?.status).toBe('imported_manual');
    expect(w.replies[0]).toContain('did not go out yet');
  });

  it.each([
    ['a term that has run out', { startDay: '2025-03-15' }, 'startDay', 'That term ends on 14th March 2026'],
    ['a term about to run out, which Stripe would charge at once', { startDay: '2025-12-24' }, 'startDay', 'invite them to join'],
    ['a start in the future', { startDay: '2027-03-15' }, 'startDay', 'in the future'],
    ['a joining day after the term started', { joinedAt: '2026-04-01' }, 'joinedAt', 'after the first day'],
    ['an organisation without its name', { kind: 'organisation' }, 'organisationName', 'organisation’s name'],
  ])('refuses %s', async (_what, over, field, message) => {
    const { answer, work } = await handleMigrationSubmission(form(over), world().deps);
    expect(work).toBeUndefined();
    expect(answer).toEqual({ response_action: 'errors', errors: { [field]: expect.stringContaining(message) } });
  });

  it('refuses someone who is a member already, and points out a similar name on another email', async () => {
    const w = world();
    await w.store.create({ ...ada, status: 'imported_manual', paidUntil: '2027-01-01', paymentMode: 'manual' }, board);
    const { answer } = await handleMigrationSubmission(form(), w.deps);
    expect(answer).toEqual({ response_action: 'errors', errors: { email: expect.stringContaining('paid until 31st December 2026') } });
    const other = JSON.stringify(preview(await handleMigrationSubmission(form({ email: 'ada@work.example' }), w.deps)));
    expect(other).toContain('Same person?');
    expect(other).toContain('ada@example.com');
  });

  it('uses the record of someone who signed up online and never paid', async () => {
    const w = world();
    const pending = await w.store.create(ada, board);
    const view = preview(await handleMigrationSubmission(form(), w.deps));
    expect(JSON.stringify(view)).toContain('They have a record already');
    await (
      await handleMigrationSubmission(press(view), w.deps)
    ).work!();
    expect(await w.store.get(pending.id)).toMatchObject({ status: 'imported_manual', paidUntil: '2027-03-15' });
  });

  it('does nothing for someone who is not an approver', async () => {
    const w = world();
    const view = preview(await handleMigrationSubmission(form(), w.deps));
    for (const s of [form({}, 'U-SOMEONE'), press(view, 'U-SOMEONE')]) expect(await handleMigrationSubmission(s, w.deps)).toEqual({ answer: { response_action: 'clear' } });
  });

  it('asks to check again when the database cannot be reached', async () => {
    const down = () => {
      throw new Error('DATABASE_URL is not set');
    };
    const { answer } = await handleMigrationSubmission(form(), { ...world().deps, store: down });
    expect(answer).toEqual({ response_action: 'errors', errors: { email: expect.stringContaining('Press Check again') } });
  });
});

it.each([
  ['2026-03-15', 'quarterly', '2026-06-15'],
  ['2025-11-30', 'quarterly', '2026-02-28'],
  ['2028-02-29', 'yearly', '2029-02-28'],
] as const)('a term from %s, %s, is paid until %s', (start, cycle, end) => {
  expect(manualTerm(start, cycle)).toEqual({ start, end });
});

it('starts the next recorded term where the paid one ends, once', async () => {
  const w = world();
  await (
    await handleMigrationSubmission(press(preview(await handleMigrationSubmission(form(), w.deps))), w.deps)
  ).work!();
  const m = (await w.store.byEmail('ada@example.com'))!;
  const record = () => recordManualPayment(m.id, { startMonth: '2027-03', sendEmail: false }, { ...w.deps, store: w.store });
  expect(await record()).toMatchObject({ result: 'recorded', certificate: { periodStart: '2027-03-15', periodEnd: '2028-03-15' } });
  expect(await record()).toMatchObject({ result: 'exists' });
  expect((await w.store.get(m.id))!.paidUntil).toBe('2028-03-15');
});

it('lets the model offer the form, and nothing more', async () => {
  const cards = new MemberCards();
  await membershipTools(memoryStore(), cards).offerMemberMigration!.execute!({}, { toolCallId: 't', messages: [] } as never);
  expect(cards.migration).toBe(true);
});

it('hands a form’s answer back through the local Socket Mode bridge', () => {
  expect(JSON.parse(toAck({ envelope_id: 'e1' }))).toEqual({ envelope_id: 'e1' });
  expect(JSON.parse(toAck({ envelope_id: 'e1' }, '{"response_action":"clear"}'))).toEqual({ envelope_id: 'e1', payload: { response_action: 'clear' } });
});
