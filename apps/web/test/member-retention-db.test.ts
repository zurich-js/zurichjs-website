/** The same on Postgres, where the data of one person is spread over many tables. Skips without Postgres. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AnonymiseRefused, KEPT_IN_HISTORY, postgresStore, type MemberStore, type NewMember, type Status } from '@zurichjs/membership';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPg } from '../../../packages/membership/test/pg.ts';
import { anonymiseEndedMembers, deleteExpiredSignIns } from '../src/server/member-retention.ts';
import type { MembershipSlack } from '../src/server/membership-slack.ts';

const db = startPg();
const migrations = join(import.meta.dirname, '../database/migrations');
const board = { kind: 'board', id: 'U08MMPMNLKZ' } as const;
const again: NewMember = {
  kind: 'person',
  name: 'Back again',
  organisationName: null,
  email: 'again@example.com',
  level: 'basic',
  cycle: 'yearly',
  category: 'passive',
  status: 'pending',
  source: 'self_serve',
  joinedAt: null,
  paidUntil: null,
  paymentMode: 'automatic',
  notes: null,
};
const nothing = { anonymised: 0, kept: 0, failed: 0, deferred: 0 };

describe.skipIf(!db)('member retention on Postgres', () => {
  let pool: pg.Pool;
  let store: MemberStore;
  beforeAll(() => {
    for (const name of readdirSync(migrations).sort()) db!.sql(readFileSync(join(migrations, name), 'utf8'));
    pool = new pg.Pool({ ...db!.connection, max: 4, query_timeout: 10_000 });
    store = postgresStore(pool);
  });
  afterAll(async () => {
    await pool.end();
    db!.stop();
  });

  const slack: MembershipSlack = { post: async () => '1', update: async () => {}, reply: async () => {}, ephemeral: async () => {} };
  const stripe =
    (open = 0) =>
    async (input: unknown) =>
      Response.json({ data: String(input).includes('status=open') ? Array.from({ length: open }, () => ({})) : [] });
  const run = (open = 0) => anonymiseEndedMembers({ env: { STRIPE_SECRET_KEY: 'sk_test_x' }, store, fetch: stripe(open) as unknown as typeof fetch, slack, log: () => {} });

  /** Every row of every table as text: where personal data could still be. */
  const everything = () => {
    const tables = db!.sql(`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`).split('\n');
    return db!.sql(tables.map((t) => `select '${t}: ' || to_jsonb(x)::text from "${t}" x order by 1;`).join('\n'));
  };
  const history = (id: string) => db!.sql(`select coalesce(string_agg(payload::text || actor_id, ''), '') from member_events where member_id = '${id}'`);
  const signedIn = (id: string, email: string) => {
    db!.sql(`insert into "user" (id, name, email, "emailVerified") values ('${id}', '', '${email}', true)`);
    db!.sql(`insert into session (id, "expiresAt", token, "updatedAt", "ipAddress", "userAgent", "userId")
             values ('s-${id}', now() + interval '1 day', 'token-${id}', now(), '198.51.100.${id.length}', 'Firefox ${id}', '${id}')`);
    db!.sql(`insert into account (id, "accountId", "providerId", "userId", "updatedAt") values ('a-${id}', '${email}', 'magic', '${id}', now())`);
  };

  /** A member with data in every place the site stores any, ended 13 months ago. */
  async function ended(key: string, patch: Partial<NewMember> = {}) {
    const email = `${key}@example.com`;
    const user = `user-${key}`;
    signedIn(user, email);
    const me = { kind: 'member', id: user } as const;
    const m = await store.create(
      {
        kind: 'organisation',
        name: `Name ${key}`,
        organisationName: `Org ${key}`,
        email,
        level: 'supporter',
        cycle: 'yearly',
        category: 'passive',
        status: 'pending',
        source: 'self_serve',
        joinedAt: null,
        paidUntil: '2025-01-01',
        paymentMode: 'automatic',
        notes: `Notes ${key}`,
        userId: user,
        ...patch,
      },
      me,
    );
    db!.sql(`update members set birth_date='1906-12-09', street='Street ${key} 1', postal_code='8008', city='City ${key}', phone='+41 ${key}' where id='${m.id}'`);
    await store.acceptTerms(m.id, '2026-11-11', me);
    await store.linkStripe(m.id, { customerId: `cus_${key}`, subscriptionId: `sub_old_${key}` }, { kind: 'stripe', id: `cus_${key}` });
    await store.retireSubscription(m.id);
    await store.linkStripe(m.id, { subscriptionId: `sub_${key}` }, { kind: 'stripe', id: 'evt_1' });
    await store.transition(m.id, { to: 'active', actor: { kind: 'stripe', id: 'evt_2' }, payload: { invoice: `in_${key}` } });
    await store.recordInvoice(m.id, `in_${key}`, `sub_${key}`, 'paid');
    await store.issueCertificate(m.id, { periodStart: '2025-01-01', periodEnd: '2026-01-01', stripeInvoiceId: `in_${key}` }, { kind: 'stripe', id: 'evt_2' });
    await store.enqueue(m.id, 'op', `mail-${key}`, { kind: 'email', to: email, subject: 's', html: `Name ${key}`, text: 't' });
    await store.saveCheckoutAttempt(m.id, { id: 'a', customer: `cus_${key}`, price: 'p', trialEnd: null, expiresAt: 1_700_000_000, account: '', url: null });
    await store.transition(m.id, { to: 'resigning', actor: me, payload: { reasons: ['moving'], note: `Note by Name ${key}` } });
    await store.confirmResignation(m.id, board, { reference: `ts-${key}` });
    await store.transition(m.id, { to: 'ended', actor: board, reason: 'resigned', payload: { reference: `ts-${key}` } });
    db!.sql(`update members set ended_at = now() - interval '13 months' where id = '${m.id}'`);
    return { id: m.id, user, email };
  }

  it('leaves nothing of the person in any table, keeps the counts and the payment reference, and runs once', async () => {
    const a = await ended('ada');
    // The board moved the membership to a new address: the first account stays behind, signed in as before.
    await store.changeEmail(a.id, 'ada-new@example.com', board);
    signedIn('user-second', 'ada-new@example.com');
    await store.linkVerifiedUser('user-second', 'ada-new@example.com');
    db!.sql(`update members set ended_at = now() - interval '13 months' where id = '${a.id}'`);
    const other = await ended('bystander');
    db!.sql(`update members set ended_at = now() - interval '11 months' where id = '${other.id}'`);
    const personal = ['ada@example.com', 'ada-new', 'Name ada', 'Org ada', 'Notes ada', 'Street ada', 'City ada', '+41 ada', '1906-12-09'];
    const traces = [...personal, 'user-ada', 'user-second', 'cus_ada', 'sub_ada', 'sub_old_ada', 'ts-ada', 'mail-ada', 'Note by'];
    const before = everything();
    for (const t of traces) expect(before, t).toContain(t);

    expect(await run()).toEqual({ ...nothing, anonymised: 1 });

    const after = everything()
      .replaceAll(/.*bystander.*/g, '')
      .replaceAll(new RegExp(`.*${other.id}.*`, 'g'), '');
    for (const t of traces) expect(after, t).not.toContain(t);
    expect(db!.sql(`select level, status, ended_reason, kind from members where id='${a.id}'`)).toBe('supporter|ended|resigned|person');
    expect(db!.sql(`select name, stripe_invoice_id, period_start from certificates where member_id='${a.id}'`)).toBe('Anonymised|in_ada|2025-01-01');
    expect(db!.sql(`select count(*) from terms_acceptances where member_id='${a.id}'`)).toBe('1');
    expect(db!.sql(`select payload from member_events where member_id='${a.id}' and to_status='resigning'`)).toBe('{"reasons": ["moving"]}');
    expect(db!.sql(`select actor_id from member_events where member_id='${a.id}' and to_status='ended'`)).toBe(board.id);

    // The other member, ended 11 months ago, is exactly as they were.
    expect(db!.sql(`select name, street, stripe_customer_id, user_id from members where id='${other.id}'`)).toBe('Name bystander|Street bystander 1|cus_bystander|user-bystander');
    expect(history(other.id)).toContain('Note by Name bystander');
    expect(db!.sql(`select count(*) from session where "userId"='user-bystander'`)).toBe('1');
    expect(db!.sql(`select count(*) from member_deliveries where member_id='${other.id}'`)).toBe('1');

    const done = everything();
    expect(await run()).toEqual(nothing);
    expect(everything()).toBe(done);
    await expect(store.anonymise(a.id, 'again')).rejects.toBeInstanceOf(AnonymiseRefused);
  });

  it('keeps the sign-in of someone who is also a sponsor contact, their sponsor record and their raffle entry', async () => {
    const s = await ended('sponsorcontact');
    const byEmail = await ended('contactbyemail');
    const plain = await ended('plainmember');
    const sponsor = db!.sql(
      `insert into sponsors (company_name, tier, cycle, payment_mode, status, source) values ('Acme', 'friend', 'yearly', 'card', 'active', 'invited') returning id`,
    );
    db!.sql(`insert into sponsor_contacts (sponsor_id, email, name, role, user_id) values ('${sponsor}', 'work@acme.ch', 'Sponsor Person', 'primary', '${s.user}')`);
    db!.sql(`insert into sponsor_contacts (sponsor_id, email, name, role) values ('${sponsor}', 'ContactByEmail@example.com', 'Second Person', 'other')`);
    const raffle = db!.sql(`insert into raffles (sponsor_id, request_id, event_id, event_title, event_date, prize, quantity, budget_minor, fulfilment, stage)
      values ('${sponsor}', gen_random_uuid(), 'e1', 'Meetup', '2026-01-01', 'A book', 1, 0, 'zurichjs', 'draft') returning id`);
    db!.sql(`insert into raffle_entries (raffle_id, name, email, claim_code, token_hash) values ('${raffle}', 'Raffle Person', '${plain.email}', 'ABCDEF', repeat('a', 64))`);

    expect(await run()).toEqual({ ...nothing, anonymised: 3 });

    expect(db!.sql(`select email, name, user_id from sponsor_contacts where user_id is not null`)).toBe(`work@acme.ch|Sponsor Person|${s.user}`);
    for (const u of [s.user, byEmail.user]) {
      expect(db!.sql(`select count(*) from "user" where id='${u}'`)).toBe('1');
      expect(db!.sql(`select count(*) from session where "userId"='${u}'`)).toBe('1');
    }
    expect(db!.sql(`select name, email from raffle_entries`)).toBe(`Raffle Person|${plain.email}`);
    // Their membership is anonymised all the same, and no longer points at the account that stays.
    for (const m of [s, byEmail]) {
      expect(db!.sql(`select name, user_id is null from members where id='${m.id}'`)).toBe('Anonymised|t');
      expect(history(m.id)).not.toContain(m.user);
    }
    expect(db!.sql(`select count(*) from "user" where id='${plain.user}'`)).toBe('0');
  });

  it('keeps a member whose account joined again on another record, until that one has ended too', async () => {
    const old = await ended('handover');
    await store.changeEmail(old.id, 'successor@example.com', board);
    const me = { kind: 'member', id: old.user } as const;
    const next = await store.create({ ...again, email: 'handover@example.com', userId: old.user }, me);
    expect(await run()).toEqual({ ...nothing, kept: 1 });
    expect(history(old.id)).toContain('Note by Name handover');
    await store.transition(next.id, { to: 'active', actor: { kind: 'stripe', id: 'evt_9' } });
    expect(db!.fails(`select member_anonymise('${old.id}', 'x')`)).toMatch(/member_rejoined/);

    // Once that membership has ended, the old record goes and the account stays with the newer one.
    await store.transition(next.id, { to: 'ended', actor: board, reason: 'lapsed' });
    expect(await run()).toEqual({ ...nothing, anonymised: 1 });
    expect(db!.sql(`select user_id, name from members where id='${next.id}'`)).toBe(`${old.user}|Back again`);
    expect(db!.sql(`select count(*) from session where "userId"='${old.user}'`)).toBe('1');
    expect(history(next.id)).toContain(old.user);

    db!.sql(`update members set ended_at = now() - interval '13 months' where id='${next.id}'`);
    expect(await run()).toEqual({ ...nothing, anonymised: 1 });
    expect(db!.sql(`select count(*) from "user" where id='${old.user}'`)).toBe('0');
  });

  it('waits exactly a year from the end', async () => {
    const { id } = await ended('boundary');
    db!.sql(`update members set ended_at = now() - interval '1 year' + interval '1 minute' where id='${id}'`);
    expect(await run()).toEqual(nothing);
    expect(db!.fails(`select member_anonymise('${id}', 'x')`)).toMatch(/member_retention_not_reached/);
    db!.sql(`update members set ended_at = now() - interval '1 year' where id='${id}'`);
    expect(await run()).toEqual({ ...nothing, anonymised: 1 });
  });

  it('refuses every membership that runs, whatever the dates say', async () => {
    for (const status of ['pending', 'active', 'past_due', 'imported_manual', 'resigning'] satisfies Status[]) {
      const { id } = await ended(`runs${status.replace('_', '')}`);
      db!.sql(`update members set status='${status}', ended_at=null, ended_reason=null, created_at=now() - interval '9 years' where id='${id}'`);
      const before = db!.sql(`select to_jsonb(m)::text from members m where id='${id}'`);
      expect(await run()).toEqual(nothing);
      expect(db!.fails(`select member_anonymise('${id}', 'x')`)).toMatch(/member_retention_not_reached/);
      expect(db!.sql(`select to_jsonb(m)::text from members m where id='${id}'`)).toBe(before);
      expect(history(id)).toContain('Note by');
    }
  });

  it('refuses open invoices, paid time, an open payment page and a billing change in the queue, and changes nothing', async () => {
    const { id } = await ended('refused');
    const before = everything();
    expect(await run(1)).toEqual({ ...nothing, kept: 1 });
    expect(everything()).toBe(before);

    db!.sql(`update members set paid_until = current_date + 1 where id='${id}'`);
    expect(await run()).toEqual(nothing);
    expect(db!.fails(`select member_anonymise('${id}', 'x')`)).toMatch(/member_retention_not_reached/);
    db!.sql(`update members set paid_until = current_date where id='${id}'`);

    db!.sql(`update member_checkout_attempts set attempt = attempt || jsonb_build_object('expiresAt', (extract(epoch from now()) + 60)::bigint) where member_id='${id}'`);
    expect(await run()).toEqual({ ...nothing, kept: 1 });
    db!.sql(`update member_checkout_attempts set attempt = attempt || '{"expiresAt": 1}' where member_id='${id}'`);

    for (const kind of ['renewal', 'billing-email']) {
      db!.sql(`insert into member_deliveries (member_id, operation, key, payload) values ('${id}', 'op', 'q', '{"kind":"${kind}"}')`);
      expect(await run()).toEqual({ ...nothing, kept: 1 });
      db!.sql(`delete from member_deliveries where key='q'`);
    }
    expect((await store.get(id))!.name).toBe('Name refused');
    expect(await run()).toEqual({ ...nothing, anonymised: 1 });
  });

  it('rolls back completely when a step fails', async () => {
    const { id } = await ended('crash');
    db!.sql(`create function boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$;
             create trigger boom before delete on member_retired_subscriptions for each row execute function boom();`);
    const before = everything();
    expect(await run()).toEqual({ ...nothing, failed: 1 });
    expect(everything()).toBe(before);
    db!.sql('drop trigger boom on member_retired_subscriptions');
    expect(await run()).toEqual({ ...nothing, anonymised: 1 });
    expect((await store.get(id))!.name).toBe('Anonymised');
  });

  it('lets two runs at once anonymise a member once', async () => {
    const { id } = await ended('twice');
    const results = await Promise.all([run(), run()]);
    expect(results.map((r) => r.anonymised).sort()).toEqual([0, 1]);
    expect(results.every((r) => r.failed === 0)).toBe(true);
    expect(db!.sql(`select count(*) from member_events where member_id='${id}' and type='anonymised'`)).toBe('1');
  });

  it('keeps the history append-only for everything else, before and after', async () => {
    const { id } = await ended('log');
    const tries = [
      `update member_events set payload = '{}' where member_id='${id}'`,
      `update member_events set payload = member_event_kept(payload) where member_id='${id}'`,
      `update member_events set actor_id = 'anonymised' where member_id='${id}'`,
      `update member_events set type = 'x' where member_id='${id}'`,
      `delete from member_events where member_id='${id}'`,
    ];
    for (const sql of tries) expect(db!.fails(sql)).toMatch(/append-only/);
    await run();
    for (const sql of tries) expect(db!.fails(sql)).toMatch(/append-only/);
    expect(db!.fails(`begin; update members set updated_at = now() where id='${id}'; ${tries[0]}; commit;`)).toMatch(/append-only/);
  });

  it('lets the transaction that anonymises redact, and rewrite nothing', async () => {
    const { id } = await ended('rewrite');
    for (const set of [`payload = '{"reasons": ["cost"]}'`, `actor_id = 'someone'`, `at = now()`, `payload = '{}', actor_id = 'anonymised'`])
      expect(db!.fails(`begin; select member_anonymise('${id}', 'x'); update member_events set ${set} where member_id='${id}'; commit;`)).toMatch(/append-only/);
    expect((await store.get(id))!.name).toBe('Name rewrite');
    expect(await run()).toEqual({ ...nothing, anonymised: 1 });
  });

  it('keeps the same payload fields in both stores', () => {
    const all = JSON.stringify(Object.fromEntries([...KEPT_IN_HISTORY, 'note', 'customerId', 'subscriptionId', 'reference', 'email'].map((k) => [k, 1])));
    const kept = JSON.parse(db!.sql(`select member_event_kept('${all}')`)) as Record<string, unknown>;
    expect(new Set(Object.keys(kept))).toEqual(KEPT_IN_HISTORY);
  });

  it('deletes expired sign-ins and old IP addresses, and nothing that still works', async () => {
    db!.sql('delete from session; delete from verification; delete from "rateLimit"; delete from admin_login_attempts');
    signedIn('user-live', 'live@example.com');
    db!.sql(
      `insert into session (id, "expiresAt", token, "updatedAt", "ipAddress", "userId") values ('s-old', now() - interval '1 second', 't-old', now(), '203.0.113.1', 'user-live')`,
    );
    db!.sql(
      `insert into verification (id, identifier, value, "expiresAt") values ('v-old', 'x', '{"email":"old@example.com"}', now() - interval '1 second'), ('v-live', 'y', '{"email":"live@example.com"}', now() + interval '10 minutes')`,
    );
    db!.sql(`insert into "rateLimit" (id, key, count, "lastRequest") values
      ('r-old', '203.0.113.1|/sign-in', 1, (extract(epoch from now() - interval '25 hours') * 1000)::bigint), ('r-live', '203.0.113.2|/sign-in', 3, (extract(epoch from now() - interval '5 minutes') * 1000)::bigint)`);
    db!.sql(`insert into admin_login_attempts (ip, at) values ('203.0.113.3', now() - interval '25 hours'), ('203.0.113.4', now())`);
    expect(await deleteExpiredSignIns(pool)).toEqual({ sessions: 1, links: 1, limits: 1, attempts: 1 });
    expect(db!.sql(`select id from session`)).toBe('s-user-live');
    expect(db!.sql(`select id from verification`)).toBe('v-live');
    expect(db!.sql(`select id from "rateLimit"`)).toBe('r-live');
    expect(db!.sql(`select ip from admin_login_attempts`)).toBe('203.0.113.4');
    expect(db!.sql(`select count(*) from "user" where id='user-live'`)).toBe('1');
    expect(await deleteExpiredSignIns(pool)).toEqual({ sessions: 0, links: 0, limits: 0, attempts: 0 });
  });
});
