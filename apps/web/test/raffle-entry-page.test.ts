/**
 * The raffle entry page through the API handlers on in-memory stores: the board sets how the sponsor
 * is named, the sponsor's privacy notice, optional questions and the planned sharing purpose before
 * entries open, previews the page (nothing sent), and opening freezes it. Entrants' answers are
 * optional, limited to what was asked, shown back to them, released to the sponsor only with consent
 * and only when the release includes them, and never reach Slack or the audit log.
 */
import { memoryRaffleStore, type RaffleStore } from '@zurichjs/raffle';
import { memoryFeeStore, memoryStore, type SponsorStore } from '@zurichjs/sponsorship';
import { beforeEach, describe, expect, it } from 'vitest';
import { handleAdminRaffle } from '../src/pages/api/membership/admin/raffles/[id]/index.ts';
import { handleRaffleSharing } from '../src/pages/api/membership/admin/raffles/[id]/sharing.ts';
import { handleEnter } from '../src/pages/api/raffle/entries.ts';
import { handleRaffleInfo } from '../src/pages/api/raffle/info.ts';
import { handleManage } from '../src/pages/api/raffle/manage.ts';
import { handleShareRead } from '../src/pages/api/sponsorship/raffles/[id]/share.ts';
import type { MembershipSlack } from '../src/server/membership-slack.ts';
import { resetRateLimits } from '../src/server/rateLimit.ts';
import type { SponsorPolicy } from '../src/server/sponsor-policy.ts';
import { OFF } from './policy.ts';

const ADMIN = 'admin-password-for-tests';
const env: Record<string, string> = {
  BETTER_AUTH_URL: 'https://zurichjs.com',
  ADMIN_PASSWORD: ADMIN,
  RESEND_API_KEY: 're_test',
  SLACK_SPONSORSHIP_CHANNEL_ID: 'C1',
  BETTER_AUTH_SECRET: 'synthetic-test-secret-for-raffle-mail-32',
};
/** The raffle terms and rules are approved; sharing is off. */
const base: SponsorPolicy = {
  ...OFF,
  raffleTerms: { version: 't-share', url: 'https://example.test/terms' },
  raffleRules: { version: 'rules-2026-12', url: 'https://zurichjs.com/raffle-rules' },
};
const approved = { version: 'share-2026-12', noticeUrl: 'https://zurichjs.com/raffle-notice', termsVersion: 't-share' };
const policy: SponsorPolicy = { ...base, raffleSharing: approved, raffleRetentionDays: 90 };
const board = { kind: 'board', id: 'admin' } as const;
const ana = { id: 'user-ana', email: 'ana@acme.ch' };
const bob = { id: 'user-bob', email: 'bob@acme.ch' };
const PURPOSE = 'send you news about Sentry for JavaScript developers';
const PRIVACY = 'https://sentry.example/privacy';
const QUESTIONS = [
  { label: 'Do you use Sentry at work?', kind: 'single', options: ['Yes', 'No', 'Not yet'] },
  { label: 'What would you like to hear about?', kind: 'text' },
];
const PAGE = { action: 'entry_page', sponsorRole: 'on_behalf', sponsorPrivacyUrl: PRIVACY, sharePurpose: PURPOSE, questions: QUESTIONS };

describe('the raffle entry page', () => {
  let sponsors: SponsorStore;
  let raffles: RaffleStore;
  let emails: { to: string[]; text: string }[];
  let slack: string[];
  let clock: Date;
  let raffleId: string;
  let anaContact: string;
  const slackFake: MembershipSlack = { post: async (t) => (slack.push(t), '1'), update: async () => undefined, reply: async () => undefined, ephemeral: async () => undefined };
  const f = (async (url: string, init: RequestInit = {}) => {
    if (url === 'https://api.resend.com/emails') {
      emails.push(JSON.parse(String(init.body)));
      return new Response('{"id":"e"}');
    }
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;
  const post = (body: unknown, admin = false) =>
    new Request('https://zurichjs.com/x', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://zurichjs.com', ...(admin ? { authorization: `Bearer ${ADMIN}` } : {}) },
      body: JSON.stringify(body),
    });
  const pub = (p = policy) => ({ env, policy: p, raffles, sponsors, fetch: f, now: () => clock, log: () => undefined });
  const adminDeps = (p = policy) => ({
    env,
    policy: p,
    store: sponsors,
    raffles,
    fees: memoryFeeStore(),
    meetups: async () => [{ id: 'event-dec', title: 'Test', date: '2026-12-09' }],
    fetch: f,
    slack: slackFake,
    now: clock.getTime(),
    log: () => undefined,
  });
  const act = (body: unknown, p = policy) => handleAdminRaffle(post(body, true), raffleId, adminDeps(p));
  const sharing = async (body?: unknown, p = policy) => {
    const r = await handleRaffleSharing(
      body === undefined ? new Request('https://zurichjs.com/x', { headers: { authorization: `Bearer ${ADMIN}` } }) : post(body, true),
      raffleId,
      adminDeps(p),
    );
    return { status: r.status, body: (await r.json()) as Record<string, any> };
  };
  const enter = (name: string, share: boolean, answers?: unknown) =>
    handleEnter(post({ raffleId, name, email: `${name}@example.com`, rules: true, share, answers, noticeVersion: approved.version }), pub());
  const json = async (r: Response | Promise<Response>) => {
    const res = await r;
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const tokenFor = (name: string) => /#t=([A-Za-z0-9_-]+)/.exec(emails.find((m) => m.to[0] === `${name}@example.com`)!.text)![1]!;
  const manage = async (name: string, action: string, p = policy) =>
    (await (await handleManage(post({ token: tokenFor(name), action, noticeVersion: approved.version }), pub(p))).json()) as Record<string, any>;
  const read = async (shareId: string, user = ana, p = policy) => {
    const r = await handleShareRead(new Request(`https://zurichjs.com/x?s=${shareId}`), raffleId, {
      env,
      policy: p,
      store: sponsors,
      raffles,
      session: async () => user,
      now: () => clock,
    });
    return { status: r.status, body: (await r.json()) as Record<string, any> };
  };

  beforeEach(async () => {
    clock = new Date('2026-12-01T10:00:00Z');
    sponsors = memoryStore({ now: () => clock });
    raffles = memoryRaffleStore({ now: () => clock });
    emails = [];
    slack = [];
    resetRateLimits();
    const { sponsor, contact } = await sponsors.create(
      {
        companyName: 'Acme AG',
        legalName: null,
        billingAddress: null,
        vatId: null,
        website: null,
        tier: 'builder',
        cycle: 'yearly',
        paymentMode: 'card',
        status: 'active',
        source: 'invited',
        startedAt: '2026-11-01',
        paidUntil: '2027-11-01',
        pricePerMeetup: null,
        notes: null,
      },
      { email: ana.email, name: 'Ana', role: 'primary' },
      board,
    );
    anaContact = contact.id;
    await sponsors.addContact(sponsor.id, { email: bob.email, name: 'Bob', role: 'other' }, board);
    const r = await raffles.create(
      {
        sponsorId: sponsor.id,
        eventId: 'event-dec',
        eventTitle: 'ZurichJS Meetup December',
        eventDate: '2026-12-09',
        prize: 'Mechanical keyboard',
        quantity: 1,
        budgetMinor: 50_000,
        fulfilment: 'zurichjs',
      },
      { kind: 'sponsor', id: ana.id },
    );
    await raffles.offer(r.id, { from: 'proposed', amountMinor: 50_000, quoteId: null, termsVersion: 't-share', actor: board });
    await raffles.accept(r.id, { version: 't-share', contactId: contact.id, actor: { kind: 'sponsor', id: ana.id } });
    await raffles.setFunding(r.id, { from: 'unpaid', to: 'paid', actor: board });
    await raffles.moveStage(r.id, { from: 'offered', to: 'ready', actor: board });
    raffleId = r.id;
  });

  it('lets the board set and preview the entry page, refuses what it should not take, and freezes it on opening', async () => {
    // Refused: an unknown role, a non-https notice, four questions, a purpose too short, a choice with one option.
    expect((await json(act({ ...PAGE, sponsorRole: 'owner' }))).status).toBe(400);
    expect((await json(act({ ...PAGE, sponsorPrivacyUrl: 'http://sentry.example/privacy' }))).body.field).toBe('sponsorPrivacyUrl');
    expect((await json(act({ ...PAGE, questions: Array.from({ length: 4 }, () => QUESTIONS[1]) }))).body.field).toBe('questions');
    expect((await json(act({ ...PAGE, sharePurpose: 'news' }))).body.field).toBe('sharePurpose');
    expect((await json(act({ ...PAGE, questions: [{ label: 'Pick one', kind: 'single', options: ['Only'] }] }))).body.field).toBe('questions.0');

    const saved = await json(act(PAGE));
    expect(saved.status).toBe(200);
    expect(saved.body.raffle.entryPage).toMatchObject({ editable: true, sponsorRole: 'on_behalf', sponsorPrivacyUrl: PRIVACY, plannedSharePurpose: PURPOSE });
    expect(saved.body.raffle.entryPage.questions.map((q: Record<string, string>) => q.id)).toEqual(['q1', 'q2']);
    // The preview is the page entrants would see now, with the sharing box as it would open.
    expect(saved.body.preview.view).toMatchObject({
      state: 'open',
      sponsorName: 'Acme AG',
      sponsorRole: 'on_behalf',
      sponsorPrivacyUrl: PRIVACY,
      rulesUrl: 'https://zurichjs.com/raffle-rules',
      sharing: { purpose: PURPOSE, sponsorPrivacyUrl: PRIVACY, answers: true },
    });
    // With sharing not approved, the preview says why there is no box.
    const off = await json(act({ action: 'preview' }, base));
    expect(off.body.preview.view.sharing).toBeNull();
    expect(off.body.preview.notes.join(' ')).toMatch(/No sharing box: Sharing with sponsors is off/);
    // Nothing is public before opening.
    expect((await handleRaffleInfo(new Request(`https://zurichjs.com/api/raffle/info?r=${raffleId}`), pub())).status).toBe(404);

    // Opening uses the planned purpose and the sponsor's notice, then freezes the page.
    expect((await json(act({ action: 'open', closesAt: '2026-12-09T19:30:00Z' }))).status).toBe(200);
    const after = await json(act({ ...PAGE, questions: [] }));
    expect(after.status).toBe(409);
    const info = (await json(handleRaffleInfo(new Request(`https://zurichjs.com/api/raffle/info?r=${raffleId}`), pub()))).body.raffle;
    expect(info).toMatchObject({ sponsorRole: 'on_behalf', sponsorPrivacyUrl: PRIVACY, sharing: { purpose: PURPOSE, answers: true } });
    expect(info.questions).toHaveLength(2);
  });

  it('keeps answers optional, limited to what was asked, and shares them only in a release that includes them', async () => {
    await act(PAGE);
    await act({ action: 'open', closesAt: '2026-12-09T19:30:00Z' });
    expect((await json(enter('kim', true, { q1: 'Maybe' }))).body.field).toBe('answers.q1');
    expect((await json(enter('kim', true, { q7: 'Yes' }))).status).toBe(400);
    expect((await json(enter('kim', true, { q1: 'Yes', q2: 'Tracing in Node' }))).status).toBe(200);
    expect((await json(enter('lee', false))).status).toBe(200);

    // The entrant sees what we keep, and the box covers the answers.
    const view = await manage('kim', 'confirm');
    expect(view.entry.answers).toEqual([
      { question: 'Do you use Sentry at work?', answer: 'Yes' },
      { question: 'What would you like to hear about?', answer: 'Tracing in Node' },
    ]);
    expect(view.entry.sharing).toMatchObject({ answers: true, given: true, counts: true });

    // The board releases name and answers; the fingerprint includes the answers as given.
    const listed = (await sharing()).body;
    expect(listed.questions).toHaveLength(2);
    const rows = listed.preview as { id: string; name: string; email: string; answers: Record<string, unknown> }[];
    expect(rows.map((r) => r.name)).toEqual(['kim']);
    const release = { action: 'release', entryIds: rows.map((r) => r.id), recipientContactId: anaContact, fields: ['name', 'answers'], days: 7, confirm: true };
    const record = JSON.stringify([raffleId, approved.version, PURPOSE, [anaContact, 'Ana', ana.email], release.fields, 7, rows.map((e) => [e.id, e.name, e.answers])]);
    const released = (await sharing({ ...release, preview: record })).body;
    expect(released.shares).toMatchObject([{ fields: ['name', 'answers'], count: 1 }]);
    expect((await read(released.shares[0].id)).body.rows).toEqual([
      {
        reference: rows[0]!.id,
        name: 'kim',
        email: '',
        answers: [
          { question: 'Do you use Sentry at work?', answer: 'Yes' },
          { question: 'What would you like to hear about?', answer: 'Tracing in Node' },
        ],
      },
    ]);

    // Answers never reach Slack or the audit log.
    expect(slack.join('\n')).not.toMatch(/Tracing in Node|kim/);
    expect(JSON.stringify(await raffles.events(raffleId))).not.toMatch(/Tracing in Node/);
  });

  it('refuses answers as a release field for a raffle without questions', async () => {
    await act({ ...PAGE, questions: [] });
    await act({ action: 'open', closesAt: '2026-12-09T19:30:00Z' });
    await enter('kim', true);
    await manage('kim', 'confirm');
    const ids = (await raffles.entries(raffleId)).map((e) => e.id);
    expect((await sharing({ action: 'release', entryIds: ids, recipientContactId: anaContact, fields: ['answers'], days: 1, confirm: true })).body.field).toBe('fields');
  });

  it('lets the board prepare the entry page on a draft', async () => {
    const sponsorId = (await raffles.get(raffleId))!.sponsorId;
    const draft = await raffles.createDraft(
      {
        sponsorId,
        eventId: 'event-dec',
        eventTitle: 'ZurichJS Meetup December',
        eventDate: '2026-12-09',
        prize: 'Hoodie',
        quantity: 1,
        budgetMinor: 10_000,
        fulfilment: 'zurichjs',
        requestId: '00000000-0000-4000-8000-000000000001',
        feeChoice: 'absorb',
      },
      board,
    );
    const r = await handleAdminRaffle(post(PAGE, true), draft.id, adminDeps());
    expect(r.status).toBe(200);
    expect(((await r.json()) as Record<string, any>).raffle.entryPage.sponsorRole).toBe('on_behalf');
  });
});
