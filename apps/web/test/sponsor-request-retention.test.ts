/** How long a request for a person is kept, the number the privacy policy names, and the daily function that deletes them. */
import { readFileSync } from 'node:fs';
import { memoryStore, type SponsorStore } from '@zurichjs/sponsorship';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import daily from '../netlify/functions/sponsorship-daily.mts';
import { CONTACT_REQUEST_RETENTION_DAYS, DELETE_BATCH, deleteOldContactRequests } from '../src/server/sponsor-request-retention.ts';
import * as sponsor from '../src/server/sponsor.ts';
import { NOW, newSponsor } from './sponsor-faults.ts';

vi.mock('../src/server/sponsor.ts', { spy: true });

const BOARD = { kind: 'board', id: 'admin' } as const;
const DAY = 86_400_000;
const after = (days: number, ms = 0) => new Date(NOW.getTime() + days * DAY + ms);
const plenty = { remaining: () => 25_000 };

let clock: Date;
let store: SponsorStore;
let n = 0;
async function sponsorship(status: 'pending' | 'active' = 'active') {
  const tag = `s${++n}`;
  const { sponsor: s, contact } = await store.create(newSponsor({ companyName: tag, status }), { email: `grace@${tag}.ch`, name: 'Grace', role: 'primary' }, BOARD);
  const ask = async (who: string) => {
    await store.requestContact(s.id, { name: who, email: `${who}@${tag}.ch`, note: 'invoices', requestedBy: contact.id }, BOARD);
    return (await store.openContactRequests(s.id)).at(-1)!.id;
  };
  return { id: s.id, ask };
}
const run = (at: Date, budget = plenty) => deleteOldContactRequests(() => store, budget, at);

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  clock = NOW;
  store = memoryStore({ now: () => clock });
});

describe('old requests for people', () => {
  it('deletes an answered request after 90 days, not before, and a second run finds nothing', async () => {
    const s = await sponsorship();
    await store.fulfilContactRequest(s.id, await s.ask('felix'), 'other', BOARD);
    await store.declineContactRequest(s.id, await s.ask('mia'), BOARD);
    expect(await run(after(90))).toBe(0);
    expect(await run(after(90, 1))).toBe(2);
    expect(await run(after(90, 1))).toBe(0);
    // The person who was added stays a contact, and the history names nobody.
    expect((await store.contacts(s.id)).map((c) => c.name)).toEqual(['Grace', 'felix']);
    expect((await store.events(s.id)).filter((e) => e.type === 'contact_requested')).toHaveLength(2);
    expect(JSON.stringify(await store.events(s.id))).not.toMatch(/felix|mia|invoices/);
  });

  it('counts from the answer, not from the request', async () => {
    const s = await sponsorship();
    const rid = await s.ask('felix');
    clock = after(100);
    await store.declineContactRequest(s.id, rid, BOARD);
    expect(await run(after(189))).toBe(0);
    expect(await run(after(191))).toBe(1);
  });

  it('deletes an open request only 90 days after its sponsorship ended', async () => {
    const [running, pending, ended, restarted] = [await sponsorship(), await sponsorship('pending'), await sponsorship(), await sponsorship()];
    for (const s of [running, pending, ended, restarted]) await s.ask('felix');
    clock = after(10);
    for (const s of [ended, restarted]) await store.transition(s.id, { to: 'ended', actor: BOARD, reason: 'terminated' });
    clock = after(20);
    await store.transition(restarted.id, { to: 'pending', actor: BOARD });
    expect(await run(after(100))).toBe(0);
    expect(await run(after(101))).toBe(1);
    expect(await store.openContactRequests(ended.id)).toEqual([]);
    for (const s of [running, pending, restarted]) expect(await store.openContactRequests(s.id)).toHaveLength(1);
  });

  it('works in batches, starts none without time, and leaves the rest for the next run', async () => {
    const deleteContactRequests = vi.fn(async () => DELETE_BATCH);
    let left = 25_000;
    const budget = { remaining: () => (left -= 9_000) + 9_000 };
    expect(await deleteOldContactRequests(() => ({ deleteContactRequests }), budget, NOW)).toBe(2 * DELETE_BATCH);
    expect(deleteContactRequests).toHaveBeenCalledTimes(2);
    expect(await deleteOldContactRequests(() => ({ deleteContactRequests }), { remaining: () => 7_999 }, NOW)).toBe(0);
    expect(deleteContactRequests).toHaveBeenCalledTimes(2);
  });

  it('never throws: not for a database that fails, nor for one that is not configured', async () => {
    const broken = { deleteContactRequests: vi.fn().mockResolvedValueOnce(DELETE_BATCH).mockRejectedValue(new Error('down')) };
    expect(await deleteOldContactRequests(() => broken, plenty, NOW)).toBe(DELETE_BATCH);
    const none = () => {
      throw new Error('DATABASE_URL is not set');
    };
    expect(await deleteOldContactRequests(none, plenty, NOW)).toBe(0);
    expect(console.error).toHaveBeenCalledTimes(2);
  });

  it('is run by the daily function, after a step before it failed', async () => {
    vi.mocked(sponsor.sponsorStore).mockReturnValue(store as ReturnType<typeof sponsor.sponsorStore>);
    vi.stubEnv('DATABASE_URL', '');
    const order: string[] = [];
    vi.spyOn(store, 'search').mockImplementation(async () => {
      order.push('daily check');
      throw new Error('the check failed');
    });
    vi.spyOn(store, 'deleteContactRequests').mockImplementation(async () => (order.push('delete requests'), 0));
    await daily();
    vi.unstubAllEnvs();
    expect(order).toEqual(['daily check', 'delete requests']);
    expect(console.error).toHaveBeenCalledWith('[sponsorship-daily] failed', expect.objectContaining({ message: 'the check failed' }));
  });
});

it('the privacy policy names the number of days', () => {
  const policy = readFileSync(new URL('../src/content/policies/privacy-policy.md', import.meta.url), 'utf8');
  const section = policy.split('\n## Sponsor Contacts\n')[1]!.split('\n## ')[0]!;
  expect([...section.matchAll(/(\d+) days/g)].map((m) => Number(m[1]))).toEqual([CONTACT_REQUEST_RETENTION_DAYS, CONTACT_REQUEST_RETENTION_DAYS]);
});
