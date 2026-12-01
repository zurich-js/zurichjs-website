/** What requests for people must do in every store: run against memory (sponsorship.test.ts) and Postgres (db.test.ts). */
import { expect, it } from 'vitest';
import { DuplicateContact, NotFound, TransitionError, type NewSponsor, type SponsorStore } from '../src/index.ts';

const board = { kind: 'board', id: 'admin' } as const;
const sponsorActor = { kind: 'sponsor', id: 'u-ada' } as const;

export function contactRequestRules(store: () => SponsorStore, acme: NewSponsor) {
  let n = 0;
  async function setup() {
    const tag = `req${++n}`;
    const { sponsor, contact } = await store().create({ ...acme, companyName: tag }, { email: `ada@${tag}.ch`, name: 'Ada', role: 'primary' }, board);
    const ask = (email: string, name = 'Felix', note: string | null = null) => store().requestContact(sponsor.id, { name, email, note, requestedBy: contact.id }, sponsorActor);
    const open = () => store().openContactRequests(sponsor.id);
    const types = async () => (await store().events(sponsor.id)).map((e) => e.type);
    return { tag, sponsor, contact, ask, open, types };
  }

  it('keeps one open request per email, in any case, and names nobody in the history', async () => {
    const { tag, contact, sponsor, ask, open, types } = await setup();
    expect(await ask(`Felix@${tag}.ch`, 'Felix Finance', 'invoices')).toBe(true);
    expect(await ask(`felix@${tag}.CH`, 'Somebody Else')).toBe(false);
    expect(await ask(`mia@${tag}.ch`, 'Mia')).toBe(true);
    const rows = await open();
    expect(rows.map((r) => [r.name, r.email, r.note, r.requestedBy, r.status])).toEqual([
      ['Felix Finance', `felix@${tag}.ch`, 'invoices', contact.id, 'open'],
      ['Mia', `mia@${tag}.ch`, null, contact.id, 'open'],
    ]);
    expect(await types()).toEqual(['created', 'contact_requested', 'contact_requested']);
    expect(JSON.stringify(await store().events(sponsor.id))).not.toMatch(/felix|mia|finance|invoices/i);
    expect((await store().summaries([sponsor.id])).get(sponsor.id)!.openRequests).toBe(2);
  });

  it('adds the person once, with the chosen role, and resolves the request', async () => {
    const { tag, sponsor, ask, open, types } = await setup();
    await ask(`felix@${tag}.ch`, 'Felix Finance');
    const [r] = await open();
    const clicks = await Promise.all([1, 2].map(() => store().fulfilContactRequest(sponsor.id, r!.id, 'billing', board)));
    expect(clicks.map((c) => c.added).sort()).toEqual([false, true]);
    expect(clicks[0]!.contact).toEqual(clicks[1]!.contact);
    expect(clicks[0]!.contact).toMatchObject({ sponsorId: sponsor.id, email: `felix@${tag}.ch`, name: 'Felix Finance', role: 'billing', addedBy: 'board', userId: null });
    expect(await open()).toEqual([]);
    expect((await types()).filter((t) => t === 'contact_added')).toHaveLength(1);
    // Asking again later is a new request; the person has access, so adding them changes no contact.
    expect(await ask(`felix@${tag}.ch`)).toBe(true);
    const [again] = await open();
    expect(await store().fulfilContactRequest(sponsor.id, again!.id, 'primary', board)).toMatchObject({ added: false, contact: { role: 'billing' } });
    expect(await open()).toEqual([]);
    expect(await store().contacts(sponsor.id)).toHaveLength(2);
    // Removed since: the request is not a way back in.
    await store().removeContact(clicks[0]!.contact.id, board);
    await expect(store().fulfilContactRequest(sponsor.id, r!.id, 'billing', board)).rejects.toBeInstanceOf(TransitionError);
  });

  it('declines once, and an answered request stays answered', async () => {
    const { tag, sponsor, ask, open, types } = await setup();
    await ask(`felix@${tag}.ch`);
    const [r] = await open();
    await store().declineContactRequest(sponsor.id, r!.id, board);
    await store().declineContactRequest(sponsor.id, r!.id, board);
    expect((await types()).filter((t) => t === 'contact_request_declined')).toHaveLength(1);
    await expect(store().fulfilContactRequest(sponsor.id, r!.id, 'other', board)).rejects.toThrow('declined already');
    expect(await store().contacts(sponsor.id)).toHaveLength(1);
    await ask(`felix@${tag}.ch`);
    const [second] = await open();
    await store().fulfilContactRequest(sponsor.id, second!.id, 'other', board);
    await expect(store().declineContactRequest(sponsor.id, second!.id, board)).rejects.toThrow('added already');
  });

  it('keeps the request open when the email belongs to another sponsor', async () => {
    const { tag, sponsor, ask, open } = await setup();
    const other = await setup();
    await store().addContact(other.sponsor.id, { email: `felix@${tag}.ch`, name: 'Felix', role: 'other' }, board);
    await ask(`felix@${tag}.ch`);
    const [r] = await open();
    await expect(store().fulfilContactRequest(sponsor.id, r!.id, 'other', board)).rejects.toBeInstanceOf(DuplicateContact);
    expect(await open()).toHaveLength(1);
    expect((await store().contactByEmail(`felix@${tag}.ch`))!.sponsorId).toBe(other.sponsor.id);
  });

  it('adding the person by hand resolves this sponsor’s request only', async () => {
    const { tag, sponsor, ask, open } = await setup();
    const other = await setup();
    await ask(`felix@${tag}.ch`);
    await other.ask(`felix@${tag}.ch`);
    await store().addContact(sponsor.id, { email: `Felix@${tag}.ch`, name: 'Felix', role: 'other' }, board);
    expect(await open()).toEqual([]);
    expect(await other.open()).toHaveLength(1);
  });

  it('deletes what was answered, or is open on an ended sponsorship, before a day; in batches, once', async () => {
    const { tag, sponsor, ask, open, types } = await setup();
    const ended = await setup();
    const soon = () => new Date(Date.now() + 3_600_000);
    const answered = async (rid: string) => store().declineContactRequest(sponsor.id, rid, board);
    await ask(`felix@${tag}.ch`);
    const [r] = await open();
    await answered(r!.id);
    await ask(`mia@${tag}.ch`);
    await ended.ask(`felix@${ended.tag}.ch`);
    await store().transition(ended.sponsor.id, { to: 'ended', actor: board, reason: 'withdrawn' });
    expect(await store().deleteContactRequests(new Date(Date.now() - 3_600_000), 100)).toBe(0);
    await answered(r!.id);
    expect(await ended.open()).toHaveLength(1);
    expect(await store().deleteContactRequests(soon(), 1)).toBe(1);
    expect(await store().deleteContactRequests(soon(), 100)).toBeGreaterThan(0);
    expect(await store().deleteContactRequests(soon(), 100)).toBe(0);
    await expect(answered(r!.id)).rejects.toBeInstanceOf(NotFound);
    expect(await ended.open()).toEqual([]);
    expect((await open()).map((x) => x.email)).toEqual([`mia@${tag}.ch`]);
    expect(await types()).toEqual(['created', 'contact_requested', 'contact_request_declined', 'contact_requested']);
  });

  it('finds no request of another sponsor, and keeps one whose author was removed', async () => {
    const { tag, sponsor, ask, open } = await setup();
    const other = await setup();
    await ask(`felix@${tag}.ch`);
    const [r] = await open();
    await expect(store().fulfilContactRequest(other.sponsor.id, r!.id, 'other', board)).rejects.toBeInstanceOf(NotFound);
    await expect(store().declineContactRequest(other.sponsor.id, r!.id, board)).rejects.toBeInstanceOf(NotFound);
    await expect(store().fulfilContactRequest(sponsor.id, 'not-a-uuid', 'other', board)).rejects.toBeInstanceOf(NotFound);
    const bob = await store().addContact(sponsor.id, { email: `bob@${tag}.ch`, name: 'Bob', role: 'other' }, board);
    await store().requestContact(sponsor.id, { name: 'Mia', email: `mia@${tag}.ch`, note: null, requestedBy: bob.id }, sponsorActor);
    await store().removeContact(bob.id, board);
    expect((await open()).find((x) => x.name === 'Mia')).toMatchObject({ requestedBy: null, status: 'open' });
  });
}
