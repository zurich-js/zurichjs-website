/**
 * Asking for a person (POST /api/sponsorship/contact-requests) and the board's answer, and what
 * the sponsor's side never says about colleagues. Real handlers on the in-memory store; Resend and
 * Slack faked (sponsor-faults.ts).
 */
import { existsSync } from 'node:fs';
import { AGREEMENT, memoryStore, type SponsorStore } from '@zurichjs/sponsorship';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleResendInvite } from '../src/pages/api/membership/admin/sponsors/[id]/invite.ts';
import { handleAdminAddContact } from '../src/pages/api/membership/admin/sponsors/[id]/contacts/index.ts';
import { handleContactRequestAnswer } from '../src/pages/api/membership/admin/sponsors/[id]/contact-requests/[rid].ts';
import { handleAdminSponsor } from '../src/pages/api/membership/admin/sponsors/[id]/index.ts';
import { handleAdminSponsors } from '../src/pages/api/membership/admin/sponsors/index.ts';
import { ALL as notAllowed, handleContactRequest } from '../src/pages/api/sponsorship/contact-requests.ts';
import { handleInvitation } from '../src/pages/api/sponsorship/invitation.ts';
import { handleLogoUpload } from '../src/pages/api/sponsorship/logo/index.ts';
import { handleSponsorMe } from '../src/pages/api/sponsorship/me.ts';
import { resetRateLimits } from '../src/server/rateLimit.ts';
import type { RaffleStore } from '@zurichjs/raffle';
import type { FeeStore } from '@zurichjs/sponsorship';
import { NOW, answer, asAdmin, env, newSponsor, post, world } from './sponsor-faults.ts';

const BOARD = { kind: 'board', id: 'admin' } as const;
const grace = { id: 'user-grace', email: 'grace@acme.ch' };
const bob = { id: 'user-bob', email: 'bob@acme.ch' };
const felix = { name: 'Felix Finance', email: 'felix@acme.ch', note: 'invoices' };
const fees = { openQuote: async () => null, acceptedQuote: async () => null } as unknown as FeeStore;
const raffles = { bySponsor: async () => [] } as unknown as RaffleStore;

let w: ReturnType<typeof world>;
let store: SponsorStore;
const admin = () => ({ env, store, fetch: w.f, slack: w.slack, logos: w.logos, now: NOW.getTime() });
const user = (u = grace) => ({ env, store, fees, raffles, fetch: w.f, slack: w.slack, logos: w.logos, session: async () => u, now: () => NOW });
const request = (body: unknown = felix, u = grace) => handleContactRequest(post('/api/sponsorship/contact-requests', body), user(u));
const respond = (id: string, rid: string, body: unknown) => handleContactRequestAnswer(asAdmin('/x', body), id, rid, admin()).then(answer);
const detail = async (id: string) => (await answer(await handleAdminSponsor(asAdmin('/x'), id, admin()))).body;

async function sponsor(over: Parameters<typeof newSponsor>[0] = {}) {
  const { sponsor: s, contact } = await store.create(newSponsor(over), { email: grace.email, name: 'Grace Hopper', role: 'primary', addedBy: 'board' }, BOARD);
  await store.linkContact(contact.id, grace.id);
  return s.id;
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  w = world();
  store = memoryStore({ now: () => NOW });
  resetRateLimits();
});

describe('a sponsor asks for a person', () => {
  it('saves the request for the board, flags it, and posts the company only', async () => {
    const id = await sponsor({ status: 'active' });
    expect(await answer(await request())).toEqual({ status: 200, body: { ok: true } });
    expect(await detail(id)).toMatchObject({
      attention: expect.arrayContaining(['person_requested']),
      contactRequests: [{ ...felix, requestedBy: 'Grace Hopper', createdAt: NOW.toISOString() }],
    });
    const list = (await answer(await handleAdminSponsors(asAdmin('/api/membership/admin/sponsors'), admin()))).body;
    expect(list.sponsors[0].attention).toContain('person_requested');
    expect(list.attentionLabels.person_requested).toBe('A person was requested');
    expect(w.slackPosts).toHaveLength(1);
    expect(w.slackPosts[0]).toContain('*Acme*');
    expect(w.slackPosts[0]).toContain(`https://zurichjs.com/admin/sponsors?id=${id}`);
    expect(w.slackPosts[0]).not.toMatch(/felix|finance|invoices|grace|hopper/i);
    expect(w.emails).toEqual([]);
  });

  it('answers the same, with one note, for a new person, one already asked for, one with access and one of another sponsor', async () => {
    const id = await sponsor({ status: 'active' });
    await store.addContact(id, { email: bob.email, name: 'Bob', role: 'billing' }, BOARD);
    await store.create(newSponsor({ companyName: 'Globex' }), { email: 'hank@globex.com', name: 'Hank', role: 'primary' }, BOARD);
    const answers = [];
    for (const email of ['new@acme.ch', 'new@acme.ch', bob.email, 'hank@globex.com']) {
      resetRateLimits();
      const r = await request({ name: 'Some One', email });
      answers.push([r.status, [...r.headers].sort(), await r.text()]);
    }
    for (const a of answers) expect(a).toEqual(answers[0]);
    expect(w.slackPosts).toHaveLength(4);
    expect((await store.openContactRequests(id)).map((r) => r.email)).toEqual(['new@acme.ch', bob.email, 'hank@globex.com']);
    expect(await store.contacts(id)).toHaveLength(2);
  });

  it.each(['pending', 'active', 'past_due', 'ending'] as const)('works while %s', async (status) => {
    await sponsor({ status });
    expect((await request()).status).toBe(200);
  });

  it('refuses an ended sponsorship, someone without one, someone who has not accepted, another site and no session', async () => {
    const id = await sponsor({ status: 'active' });
    await store.addContact(id, { email: 'pat@acme.ch', name: 'Pat', role: 'other', addedBy: 'sponsor' }, BOARD);
    expect((await request(felix, { id: 'user-pat', email: 'pat@acme.ch' })).status).toBe(404);
    expect((await request(felix, { id: 'user-x', email: 'x@x.ch' })).status).toBe(404);
    const foreign = new Request('https://zurichjs.com/x', { method: 'POST', headers: { origin: 'https://evil.example' }, body: JSON.stringify(felix) });
    expect((await handleContactRequest(foreign, user())).status).toBe(403);
    expect((await handleContactRequest(post('/x', felix), { ...user(), session: async () => null })).status).toBe(401);
    await store.transition(id, { to: 'ended', actor: BOARD, reason: 'terminated' });
    expect((await request()).status).toBe(409);
    expect(await store.openContactRequests(id)).toEqual([]);
    expect(w.slackPosts).toEqual([]);
  });

  it.each([
    [{ ...felix, name: '' }, 'name'],
    [{ ...felix, name: 'see https://x.example' }, 'name'],
    [{ ...felix, email: 'felix' }, 'email'],
    [{ ...felix, note: '<b>' }, 'note'],
    [{ ...felix, note: 'x'.repeat(301) }, 'note'],
  ])('names the field that is wrong: %o', async (body, field) => {
    await sponsor({ status: 'active' });
    expect(await answer(await request(body))).toMatchObject({ status: 400, body: { field } });
    expect(w.slackPosts).toEqual([]);
  });

  it('limits a person to 5 an hour, and a sponsorship to 10', async () => {
    const id = await sponsor({ status: 'active' });
    const people = [grace, bob, { id: 'user-cem', email: 'cem@acme.ch' }];
    for (const p of people.slice(1)) await store.linkContact((await store.addContact(id, { email: p.email, name: 'P', role: 'other' }, BOARD)).id, p.id);
    const statuses = async (u: typeof grace, n: number) => {
      const out = [];
      for (let i = 0; i < n; i++) out.push((await request({ ...felix, email: `${u.id}-${i}@acme.ch` }, u)).status);
      return out;
    };
    expect(await statuses(grace, 6)).toEqual([200, 200, 200, 200, 200, 429]);
    expect(await statuses(bob, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(await statuses(people[2]!, 1)).toEqual([429]);
  });

  it('is the only sponsor-side write about people: the old routes are gone', async () => {
    const r = await notAllowed({} as never);
    expect([r.status, r.headers.get('allow')]).toEqual([405, 'POST']);
    expect(existsSync(new URL('../src/pages/api/sponsorship/contacts', import.meta.url))).toBe(false);
  });
});

describe('the board answers', () => {
  async function asked(over: Parameters<typeof newSponsor>[0] = { status: 'active' }) {
    const id = await sponsor(over);
    await request();
    const [r] = await store.openContactRequests(id);
    return { id, rid: r!.id };
  }

  it('adds the person with a role and emails them how to sign in, once for a double click', async () => {
    const { id, rid } = await asked();
    const both = await Promise.all([1, 2].map(() => respond(id, rid, { action: 'add', role: 'billing' })));
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both.map((r) => r.body.added).sort()).toEqual([false, true]);
    expect(await store.contacts(id)).toHaveLength(2);
    expect(await store.contactByEmail(felix.email)).toMatchObject({ role: 'billing', addedBy: 'board' });
    expect(w.emails.map((e) => [e.to, e.subject])).toEqual([[['felix@acme.ch'], 'You can now manage Acme’s ZurichJS sponsorship']]);
    expect(w.emails[0]!.text).toContain('Hi Felix\n\nAcme asked us to give you access.\n');
    expect(w.emails[0]!.text).toContain('How we use your data:\nhttps://zurichjs.com/policies/privacy-policy#sponsor-contacts\n');
    expect(await detail(id)).toMatchObject({ contactRequests: [] });
    expect((await detail(id)).attention).not.toContain('person_requested');
    // They sign in without an invitation to accept.
    expect((await answer(await handleSponsorMe(new Request('https://zurichjs.com/x'), user({ id: 'user-felix', email: felix.email })))).body).toMatchObject({
      contact: { email: felix.email },
      sponsor: { companyName: 'Acme' },
    });
  });

  it('adds a colleague by default, without an email when the box is unticked', async () => {
    const { id, rid } = await asked();
    expect(await respond(id, rid, { action: 'add', sendEmail: false })).toMatchObject({ status: 200, body: { added: true, emailed: 0, contact: { role: 'other' } } });
    expect(w.emails).toEqual([]);
  });

  it('a sponsorship waiting for payment sends the invitation; a failed email keeps the contact and says so', async () => {
    const { id, rid } = await asked({});
    w.failEmails();
    expect(await respond(id, rid, { action: 'add' })).toMatchObject({ status: 200, body: { added: true, emailed: 0 } });
    expect(await respond(id, rid, { action: 'add' })).toMatchObject({ status: 200, body: { added: false, emailed: 1 } });
    expect(w.emails.map((e) => e.subject)).toEqual(['Acme’s ZurichJS sponsorship is ready to confirm']);
  });

  it('an email of another sponsor is a 409 and the request stays open', async () => {
    const { id, rid } = await asked();
    await store.create(newSponsor({ companyName: 'Globex' }), { email: felix.email, name: 'Felix', role: 'primary' }, BOARD);
    expect(await respond(id, rid, { action: 'add' })).toEqual({
      status: 409,
      body: { ok: false, error: 'That email already belongs to another sponsor. The request stays open.', field: 'email' },
    });
    expect(await store.openContactRequests(id)).toHaveLength(1);
    expect(w.emails).toEqual([]);
  });

  it('declines without emailing anyone; an answered request stays answered', async () => {
    const { id, rid } = await asked();
    expect(await respond(id, rid, { action: 'decline' })).toEqual({ status: 200, body: { ok: true } });
    expect((await respond(id, rid, { action: 'decline' })).status).toBe(200);
    expect(await respond(id, rid, { action: 'add' })).toMatchObject({ status: 409, body: { error: 'This request was declined already.' } });
    expect(await store.contacts(id)).toHaveLength(1);
    expect(w.emails).toEqual([]);
    expect(w.slackPosts).toHaveLength(1);
  });

  it('adding the same email by hand resolves the request', async () => {
    const { id } = await asked();
    expect((await handleAdminAddContact(asAdmin('/x', { name: 'Felix', email: 'FELIX@acme.ch' }), id, admin())).status).toBe(200);
    expect((await answer(await handleResendInvite(asAdmin('/x', { requestId: 'click-000001' }), id, admin()))).body).toMatchObject({ emailed: 2 });
    for (const e of w.emails) expect(e.text).not.toMatch(/asked us to give you access|privacy-policy/);
    expect((await detail(id)).contactRequests).toEqual([]);
  });

  it('a person who had access is told again; one who still has to accept an invitation is not', async () => {
    const id = await sponsor({ status: 'active' });
    await store.addContact(id, { email: bob.email, name: 'Bob', role: 'billing' }, BOARD);
    await store.addContact(id, { email: 'pat@acme.ch', name: 'Pat', role: 'other', addedBy: 'sponsor' }, BOARD);
    await request({ name: 'Bob', email: bob.email });
    await request({ name: 'Pat', email: 'pat@acme.ch' });
    const [b, p] = await store.openContactRequests(id);
    expect(await respond(id, b!.id, { action: 'add', role: 'primary' })).toMatchObject({ body: { added: false, emailed: 1, contact: { role: 'billing' } } });
    expect(await respond(id, p!.id, { action: 'add' })).toMatchObject({ body: { added: false, emailed: 0, contact: { pending: true } } });
    // Their invitation still works as it did.
    expect((await handleInvitation(post('/x', { decision: 'accept' }), user({ id: 'user-pat', email: 'pat@acme.ch' }))).status).toBe(200);
  });

  it('refuses an unknown request, action and role, an ended sponsorship, and a visitor', async () => {
    const { id, rid } = await asked();
    expect((await respond(id, 'r_999', { action: 'add' })).status).toBe(404);
    expect((await respond('s_999', rid, { action: 'add' })).status).toBe(404);
    expect((await respond(id, rid, { action: 'other' })).status).toBe(400);
    expect(await respond(id, rid, { action: 'add', role: 'owner' })).toMatchObject({ status: 400, body: { field: 'role' } });
    expect((await handleContactRequestAnswer(post('/x', { action: 'add' }), id, rid, admin())).status).toBe(401);
    await store.transition(id, { to: 'ended', actor: BOARD, reason: 'terminated' });
    expect((await respond(id, rid, { action: 'add' })).status).toBe(409);
    expect((await detail(id)).attention).not.toContain('person_requested');
    expect((await respond(id, rid, { action: 'decline' })).status).toBe(200);
  });
});

describe('what a sponsor sees of their colleagues', () => {
  it('the account answer holds the signed-in person only: no other name, email or role but a signer’s name and role', async () => {
    const id = await sponsor({ status: 'active' });
    const colleague = await store.addContact(id, { email: bob.email, name: 'Bob Builder', role: 'billing' }, BOARD);
    await store.linkContact(colleague.id, bob.id);
    await store.addContact(id, { email: 'pat@acme.ch', name: 'Pat Pending', role: 'other', addedBy: 'sponsor' }, BOARD);
    await request(felix, bob);
    const form = new FormData();
    form.set('file', new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'logo.svg', { type: 'image/svg+xml' }));
    const uploaded = await handleLogoUpload(new Request('https://zurichjs.com/x', { method: 'POST', headers: { origin: 'https://zurichjs.com' }, body: form }), user(bob));
    expect((await answer(uploaded)).body.logo).toMatchObject({ filename: 'logo.svg', uploadedBy: 'sponsor' });
    await store.acceptAgreement(id, { version: AGREEMENT.version, signerName: 'Bob Signer', signerTitle: 'CTO', signerEmail: bob.email, context: 'start', summary: 'x' }, BOARD);

    const mine = (await answer(await handleSponsorMe(new Request('https://zurichjs.com/x'), user()))).body;
    expect(mine.contact).toMatchObject({ name: 'Grace Hopper', email: grace.email, role: 'primary' });
    expect(mine).not.toHaveProperty('contacts');
    expect(mine.logos).toMatchObject([{ filename: 'logo.svg', uploadedBy: 'sponsor' }]);
    expect(mine.agreements).toMatchObject([{ signerName: 'Bob Signer', signerTitle: 'CTO' }]);
    expect(mine.signer).toBeNull();
    const text = JSON.stringify(mine);
    for (const hidden of [bob.email, 'Builder', 'pat@', 'Pending', 'felix@', 'Finance', 'billing"']) expect(text).not.toContain(hidden);
    // The board still sees all of it.
    expect((await detail(id)).logos).toMatchObject([{ uploadedBy: bob.email }]);
    expect((await detail(id)).agreements).toMatchObject([{ signerEmail: bob.email }]);
  });
});
