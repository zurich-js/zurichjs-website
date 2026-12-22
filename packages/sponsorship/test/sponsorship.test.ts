import { describe, expect, it } from 'vitest';
import { contactRequestRules } from './contact-requests.ts';
import {
  TransitionError,
  changeTiming,
  checkTransition,
  chf,
  feeLabel,
  fromLookupKey,
  memoryStore,
  priceLookupKey,
  samePartnerName,
  bundleLabel,
  DuplicateContact,
  TIERS,
  type NewSponsor,
} from '../src/index.ts';

const acme: NewSponsor = {
  companyName: 'Acme',
  legalName: null,
  billingAddress: null,
  vatId: null,
  website: null,
  tier: 'friend',
  cycle: 'quarterly',
  paymentMode: 'card',
  status: 'pending',
  source: 'invited',
  startedAt: null,
  paidUntil: null,
  pricePerMeetup: null,
  notes: null,
};
const board = { kind: 'board', id: 'admin' } as const;
const stripe = { kind: 'stripe', id: 'evt_1' } as const;
const sponsor = { kind: 'sponsor', id: 'u1' } as const;

describe('tiers and fees', () => {
  it('has the owner’s quarterly prices and production’s others', () => {
    expect(TIERS.map((t) => [t.key, t.fees.quarterly])).toEqual([
      ['supporter', 420],
      ['friend', 840],
      ['builder', 1400],
      ['champion', 2100],
    ]);
    for (const t of TIERS) expect(t.fees.yearly).toBe(t.fees.monthly * 10);
  });
  it('writes amounts like /partners and round-trips lookup keys', () => {
    expect(chf(7500)).toBe('CHF 7’500');
    expect(feeLabel('champion', 'once')).toBe('CHF 1’000 for one meetup');
    expect(feeLabel('friend', 'quarterly')).toBe('CHF 840 a quarter');
    expect(fromLookupKey(priceLookupKey('builder', 'yearly'))).toEqual({ tier: 'builder', cycle: 'yearly' });
    expect(fromLookupKey('member_basic_yearly')).toBeNull();
  });
  it('applies upgrades on the same cycle now, everything else at renewal', () => {
    expect(changeTiming({ tier: 'friend', cycle: 'monthly' }, { tier: 'builder', cycle: 'monthly' })).toBe('now');
    expect(changeTiming({ tier: 'builder', cycle: 'monthly' }, { tier: 'friend', cycle: 'monthly' })).toBe('renewal');
    expect(changeTiming({ tier: 'friend', cycle: 'monthly' }, { tier: 'builder', cycle: 'yearly' })).toBe('renewal');
    expect(changeTiming({ tier: 'friend', cycle: 'monthly' }, { tier: 'friend', cycle: 'monthly' })).toBe('none');
  });
});

describe('status machine', () => {
  it('lets only Stripe or the board start a sponsorship, and needs a reason to end one', () => {
    expect(() => checkTransition({ status: 'pending' }, 'active', 'sponsor')).toThrow(TransitionError);
    expect(checkTransition({ status: 'pending' }, 'active', 'board').to).toBe('active');
    expect(() => checkTransition({ status: 'active' }, 'ended', 'board')).toThrow(/why/);
    expect(() => checkTransition({ status: 'active' }, 'ended', 'stripe', 'terminated')).toThrow(/cannot end/);
    expect(checkTransition({ status: 'active' }, 'ended', 'script', 'completed').endedReason).toBe('completed');
  });
  it('lets the sponsor end and undo, never end outright', () => {
    expect(checkTransition({ status: 'active' }, 'ending', 'sponsor').to).toBe('ending');
    expect(checkTransition({ status: 'ending' }, 'active', 'sponsor').to).toBe('active');
    expect(() => checkTransition({ status: 'active' }, 'ended', 'sponsor', 'cancelled')).toThrow(TransitionError);
  });
});

describe('memory store', () => {
  it('creates a sponsor with its contact, and keeps emails unique', async () => {
    const store = memoryStore();
    const { sponsor: s, contact } = await store.create(acme, { email: ' Ada@Acme.ch ', name: 'Ada', role: 'primary' }, board);
    expect(contact.email).toBe('ada@acme.ch');
    expect((await store.contactByEmail('ADA@acme.ch'))?.sponsorId).toBe(s.id);
    await expect(store.addContact(s.id, { email: 'ada@acme.ch', name: 'x', role: 'other' }, board)).rejects.toBeInstanceOf(DuplicateContact);
    // Search is by company only: contact details never match.
    expect(await store.search({ q: 'ada' })).toEqual([]);
    expect((await store.search({ q: 'acm' })).map((x) => x.id)).toEqual([s.id]);
  });
  it('records ending dates and clears them on undo', async () => {
    const store = memoryStore();
    const { sponsor: s } = await store.create(acme, { email: 'a@acme.ch', name: 'A', role: 'primary' }, board);
    await store.transition(s.id, { from: 'pending', to: 'active', actor: stripe });
    const ending = await store.transition(s.id, { to: 'ending', actor: sponsor, endsAt: '2027-01-01' });
    expect(ending).toMatchObject({ status: 'ending', endsAt: '2027-01-01' });
    expect(ending.endRequestedAt).not.toBeNull();
    const back = await store.transition(s.id, { from: 'ending', to: 'active', actor: sponsor });
    expect(back).toMatchObject({ endsAt: null, endRequestedAt: null });
    await expect(store.transition(s.id, { from: 'ending', to: 'active', actor: sponsor })).rejects.toThrow(/changed/);
  });
  it('keeps a bundle of meetups in date order, one row per meetup', async () => {
    const store = memoryStore();
    const { sponsor: s } = await store.create({ ...acme, cycle: 'once', pricePerMeetup: 500 }, { email: 'a@acme.ch', name: 'A', role: 'primary' }, board);
    await store.setMeetups(
      s.id,
      [
        { eventId: 'e2', title: 'January', date: '2027-01-13' },
        { eventId: 'e1', title: 'December', date: '2026-12-09' },
        { eventId: 'e1', title: 'December', date: '2026-12-09' },
      ],
      board,
    );
    expect((await store.meetups(s.id)).map((m) => m.eventId)).toEqual(['e1', 'e2']);
    expect(bundleLabel('friend', 2, 500)).toBe('CHF 1’000 for 2 meetups (CHF 500 each)');
    expect(bundleLabel('champion', 1, null)).toBe('CHF 1’000 for one meetup');
  });
  it('keeps the history of covered meetups: taken off, never deleted, confirmed again on return', async () => {
    const store = memoryStore();
    const { sponsor: s } = await store.create(acme, { email: 'c@acme.ch', name: 'C', role: 'primary' }, board);
    await store.cover(s.id, { eventId: 'e1', title: 'December', date: '2026-12-09' }, board);
    await store.cover(s.id, { eventId: 'e2', title: 'January', date: '2027-01-13' }, board);
    expect((await store.uncover(s.id, 'e1', board)).map((m) => m.eventId)).toEqual(['e2']);
    await expect(store.uncover(s.id, 'e1', board)).rejects.toThrow(/No covered meetup/);
    const history = await store.coverage(s.id);
    expect(history.map((r) => [r.eventId, r.removedBy])).toEqual([
      ['e1', 'board'],
      ['e2', null],
    ]);
    // A bundle move takes off what is not in the new list and brings back what is.
    await store.setMeetups(s.id, [{ eventId: 'e1', title: 'December', date: '2026-12-09' }], sponsor);
    expect((await store.meetups(s.id)).map((m) => m.eventId)).toEqual(['e1']);
    expect((await store.coverage(s.id)).map((r) => [r.eventId, r.confirmedBy, r.removedBy])).toEqual([
      ['e1', 'sponsor', null],
      ['e2', 'board', 'sponsor'],
    ]);
    expect((await store.events(s.id)).map((e) => e.type)).toEqual(['created', 'meetup_covered', 'meetup_covered', 'meetup_uncovered', 'meetups_set']);
  });

  it('summarises many sponsors as their own reads do', async () => {
    const store = memoryStore();
    const { sponsor: a } = await store.create({ ...acme, cycle: 'once' }, { email: 'a@acme.ch', name: 'A', role: 'primary' }, board);
    const { sponsor: b } = await store.create({ ...acme, companyName: 'Bare' }, { email: 'b@bare.ch', name: 'B', role: 'primary' }, board);
    await store.setMeetups(
      a.id,
      [
        { eventId: 'e2', title: 'January', date: '2027-01-13' },
        { eventId: 'e1', title: 'December', date: '2026-12-09' },
      ],
      board,
    );
    await store.addLogo(a.id, { blobKey: 'l1', contentType: 'image/png', bytes: 10, filename: 'old.png', uploadedBy: 'board' }, board);
    await store.addLogo(a.id, { blobKey: 'l2', contentType: 'image/png', bytes: 10, filename: 'new.png', uploadedBy: 'a@acme.ch' }, sponsor);
    await store.addDocument(a.id, { blobKey: 'd1', filename: 'contract.pdf', bytes: 10, signedOn: '2026-11-10', uploadedBy: 'board' }, board);
    const summaries = await store.summaries([a.id, b.id]);
    for (const id of [a.id, b.id])
      expect(summaries.get(id)).toEqual({
        meetups: await store.meetups(id),
        hasContract: (await store.documents(id)).length > 0,
        latestLogo: (await store.logos(id))[0] ?? null,
        openRequests: 0,
      });
    expect(summaries.get(a.id)?.latestLogo?.filename).toBe('new.png');
  });

  it('says which sponsorships ever ran', async () => {
    const store = memoryStore();
    const add = async (email: string) => (await store.create(acme, { email, name: 'A', role: 'primary' }, board)).sponsor.id;
    const [ran, withdrawn, pending] = [await add('a@x.ch'), await add('b@x.ch'), await add('c@x.ch')];
    await store.transition(ran, { to: 'active', actor: board });
    for (const id of [ran, withdrawn]) await store.transition(id, { to: 'ended', reason: id === ran ? 'terminated' : 'withdrawn', actor: board });
    expect(await store.everRan([ran, withdrawn, pending, 'nobody'])).toEqual(new Set([ran]));
    expect(await store.everRan([])).toEqual(new Set());
  });
});

describe('requests for people, in memory', () => {
  const store = memoryStore();
  contactRequestRules(() => store, acme);
});

describe('partner names', () => {
  it('match without case, accents, spaces, punctuation and a closing AG, GmbH or SA', () => {
    for (const [a, b] of [
      ['GetYourGuide', 'Get Your Guide AG'],
      ['Novu', 'NOVU GmbH'],
      ['SAE Institute Zürich', 'sae institute zurich'],
      ['Orbiz Josef S.A.', 'Orbiz-Josef'],
      ['日本', '日本 AG'],
    ] as const)
      expect(samePartnerName(a, b), `${a} / ${b}`).toBe(true);
    for (const [a, b] of [
      ['FIN', 'Trust FIN GmbH'],
      ['FIN', 'Finnair'],
      ['SA', 'AG'],
      ['Visa', 'Vi'],
      ['日本', '中国'],
      ['', ''],
      ['!', '?'],
    ] as const)
      expect(samePartnerName(a, b), `${a} / ${b}`).toBe(false);
  });
});
