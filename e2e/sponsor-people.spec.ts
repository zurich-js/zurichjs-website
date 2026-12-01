/**
 * People of a sponsorship: the sponsor asks for one on /partners/account and never sees who has
 * access; the board adds or declines them in /admin/sponsors. Both pages run against the real
 * handlers on one in-memory store, with Slack and Resend faked.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import type { NewSponsor } from '@zurichjs/sponsorship';
import { AGREEMENT } from '../packages/sponsorship/src/agreement.ts';
import { peopleHandlers } from './fixtures/people-server.ts';

let api: Awaited<ReturnType<typeof peopleHandlers>>;
test.beforeAll(async () => {
  api = await peopleHandlers();
});

const ACCOUNT = '/partners/account';
const BOARD = { kind: 'board', id: 'admin' } as const;
const grace = { id: 'user-grace', email: 'grace@acme.example' };
const ORIGIN = 'https://zurichjs.com';

/** PEOPLE_SHOTS=<dir> also saves screenshots there. */
const shot = async (page: Page, name: string, locator?: Locator) => {
  const dir = process.env.PEOPLE_SHOTS;
  if (!dir) return;
  const path = `${dir}/${name}-${page.viewportSize()!.width}.png`;
  if (locator) return void (await locator.screenshot({ path }));
  await page.evaluate(() => scrollTo(0, 0));
  await page.screenshot({ path, fullPage: true });
};
const axe = async (page: Page) => {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

/** Acme, running, with Grace (signed in), two colleagues, one invitation nobody accepted, a logo and a signature. */
async function acme(page: Page, over: Partial<NewSponsor> = { status: 'active', startedAt: '2026-11-02', paidUntil: '2027-02-02' }) {
  api.resetRateLimits();
  const w = api.world();
  const store = api.memoryStore({ now: () => api.NOW });
  const { sponsor, contact } = await store.create(api.newSponsor(over), { email: grace.email, name: 'Grace Hopper', role: 'primary', addedBy: 'board' }, BOARD);
  await store.linkContact(contact.id, grace.id);
  const bob = await store.addContact(sponsor.id, { email: 'bob@acme.example', name: 'Bob Builder', role: 'billing' }, BOARD);
  await store.addContact(sponsor.id, { email: 'pat@acme.example', name: 'Pat Pending', role: 'other', addedBy: 'sponsor' }, BOARD);
  await store.addLogo(sponsor.id, { blobKey: 'l', contentType: 'image/svg+xml', bytes: 90, filename: 'acme.svg', uploadedBy: bob.email }, BOARD);
  await store.acceptAgreement(
    sponsor.id,
    { version: AGREEMENT.version, signerName: 'Sina Signer', signerTitle: 'CTO', signerEmail: 'sina@acme.example', context: 'start', summary: 'Community Friend, quarterly' },
    BOARD,
  );
  const user = {
    env: api.env,
    store,
    fetch: w.f,
    slack: w.slack,
    session: async () => grace,
    now: () => api.NOW,
    fees: { openQuote: async () => null, acceptedQuote: async () => null } as never,
    raffles: { bySponsor: async () => [] } as never,
  };
  const admin = { env: api.env, store, fetch: w.f, slack: w.slack, now: api.NOW.getTime() };
  /** Every answer the site gave to the browser, as text. */
  const answers: string[] = [];
  const respond = async (route: Route, handler: (r: Request) => Promise<Response>, headers: Record<string, string> = {}) => {
    const r = route.request();
    const url = new URL(r.url());
    const res = await handler(
      new Request(ORIGIN + url.pathname + url.search, { method: r.method(), headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers }, body: r.postData() }),
    );
    const body = await res.text();
    answers.push(body);
    await route.fulfill({ status: res.status, contentType: 'application/json', body });
  };
  await page.route('**/api/sponsorship/**', (r) => r.fulfill({ json: { ok: true, once: false, checked: true, meetups: [], raffles: [] } }));
  await page.route('**/api/sponsorship/logo/*', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>' }));
  await page.route('**/api/sponsorship/me', (r) => respond(r, (x) => api.handleSponsorMe(x, user)));
  await page.route('**/api/sponsorship/contact-requests', (r) => respond(r, (x) => api.handleContactRequest(x, user)));

  const bearer = { authorization: `Bearer ${api.ADMIN}` };
  // The parts of the page that are not about people do not load.
  await page.route('**/api/membership/admin/**', (r) => r.fulfill({ status: 502, json: { ok: false, error: 'Not in this test.' } }));
  await page.route('**/api/membership/admin/session', (r) => r.fulfill({ json: { ok: true, signedIn: true } }));
  await page.route(/\/api\/membership\/admin\/sponsors(\?.*)?$/, (r) => respond(r, (x) => api.handleAdminSponsors(x, admin), bearer));
  await page.route(`**/api/membership/admin/sponsors/${sponsor.id}`, (r) => respond(r, (x) => api.handleAdminSponsor(x, sponsor.id, admin), bearer));
  await page.route(`**/api/membership/admin/sponsors/${sponsor.id}/contact-requests/*`, (r) =>
    respond(r, (x) => api.handleContactRequestAnswer(x, sponsor.id, new URL(x.url).pathname.split('/').at(-1)!, admin), bearer),
  );
  const ask = (name: string, email: string, note: string | null = null) =>
    store.requestContact(sponsor.id, { name, email, note, requestedBy: contact.id }, { kind: 'sponsor', id: grace.id });
  return { w, store, id: sponsor.id, answers, ask };
}

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (e) => expect.soft(e.message, 'no error on the page').toBeNull());
  await page.clock.setFixedTime(api.NOW);
});

const section = (page: Page) => page.getByRole('region', { name: 'Add a person', exact: true });

test.describe('asking for a person on /partners/account', () => {
  test('nothing on the page or in its answers says who the colleagues are', async ({ page }) => {
    const { answers } = await acme(page);
    await page.goto(ACCOUNT);
    await expect(section(page)).toBeVisible();
    await expect(page.locator('main')).toContainText('Uploaded on 18th Nov 2026');
    await page.getByText('Signed agreements (1)').click();
    // The signer is on the signed agreement: the company's own record.
    await expect(page.locator('main')).toContainText('Signed by Sina Signer, CTO');
    const everything = [await page.content(), ...answers].join('\n');
    expect(answers.length).toBeGreaterThan(0);
    for (const hidden of ['Bob', 'bob@', 'Builder', 'Pat Pending', 'pat@', 'sina@', 'Billing contact', 'Not joined yet']) expect(everything).not.toContain(hidden);
    await expect(page.getByRole('heading', { name: 'People' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /remove/i })).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(/\b\d+ (person|people)\b/);
    expect(await axe(page)).toEqual([]);
    await shot(page, 'account');
  });

  test('the request by keyboard: errors, sent, and the same answer for someone with access and someone asked before', async ({ page }) => {
    const { store, id, w, answers } = await acme(page);
    await page.goto(ACCOUNT);
    const s = section(page);
    await expect(s).toContainText('Need a colleague to have access? Tell us who, and we add them.');
    await expect(s.getByRole('form', { name: 'Add a person' })).toBeVisible();
    await s.getByRole('button', { name: 'Request' }).focus();
    await page.keyboard.press('Enter');
    await expect(s.getByLabel('Name')).toBeFocused();
    await expect(s).toContainText('Add their name.');
    await expect(s).toContainText('Enter an email like name@example.com.');
    expect(await axe(page)).toEqual([]);
    await shot(page, 'request-errors', s);

    const sent = s.getByRole('status').filter({ hasText: 'Request sent. We will add them and email them.' });
    const send = async (name: string, email: string, what: string) => {
      await s.getByLabel('Name').focus();
      await page.keyboard.type(name);
      await page.keyboard.press('Tab');
      await page.keyboard.type(email);
      await page.keyboard.press('Tab');
      await page.keyboard.type(what);
      await page.keyboard.press('Enter');
      await expect(sent).toBeFocused();
      for (const label of ['Name', 'Work email', 'What for (optional)']) await expect(s.getByLabel(label)).toHaveValue('');
      return sent.textContent();
    };
    const before = answers.length;
    const first = await send('Felix Finance', 'felix@acme.example', 'Invoices');
    expect(await axe(page)).toEqual([]);
    await shot(page, 'request-sent', s);
    expect(await send('Felix Finance', 'felix@acme.example', '')).toBe(first);
    expect(await send('Bob', 'bob@acme.example', '')).toBe(first);
    expect(answers.slice(before)).toEqual(Array(3).fill('{"ok":true}'));
    expect((await store.openContactRequests(id)).map((r) => [r.email, r.note])).toEqual([
      ['felix@acme.example', 'Invoices'],
      ['bob@acme.example', null],
    ]);
    expect(w.slackPosts.join()).not.toMatch(/felix|bob|invoices|grace/i);

    // A refusal from the server: the field it names, then the limit.
    await s.getByLabel('Name').fill('https://x.example');
    await s.getByLabel('Work email').fill('x@acme.example');
    await s.getByRole('button', { name: 'Request' }).click();
    await expect(s).toContainText('Write their name without links or line breaks.');
    await s.getByLabel('Name').fill('Xenia');
    await s.getByRole('button', { name: 'Request' }).click();
    await expect(sent).toBeFocused();
    await s.getByLabel('Name').fill('Yan');
    await s.getByLabel('Work email').fill('y@acme.example');
    await s.getByRole('button', { name: 'Request' }).click();
    await expect(s.getByRole('alert')).toHaveText('Too many requests. Try again in an hour.');
    // What they typed stays.
    await expect(s.getByLabel('Name')).toHaveValue('Yan');
  });

  for (const status of ['pending', 'past_due', 'ending'] as const)
    test(`is there while ${status}, before the documents`, async ({ page }) => {
      await acme(page, { status, startedAt: '2026-11-02', paidUntil: '2027-02-02' });
      await page.goto(ACCOUNT);
      await expect(section(page)).toBeVisible();
      const headings = await page.locator('main h2').allTextContents();
      expect(headings.indexOf('Add a person')).toBe(headings.indexOf('Documents') - 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });

  test('is not there once the sponsorship has ended', async ({ page }) => {
    const { store, id } = await acme(page);
    await store.transition(id, { to: 'ended', actor: BOARD, reason: 'cancelled' });
    await page.goto(ACCOUNT);
    await expect(page.getByRole('heading', { name: 'Documents', exact: true })).toBeVisible();
    await expect(page.getByText('Add a person')).toHaveCount(0);
  });
});

test.describe('the board answers in /admin/sponsors', () => {
  const requested = (page: Page) => page.getByRole('region', { name: 'Requested people' });

  test('the list and the sponsor say a person was requested; adding one emails them', async ({ page }) => {
    const { store, id, ask, w } = await acme(page);
    await ask('Felix Finance', 'felix@acme.example', 'Invoices');
    await page.goto('/admin/sponsors');
    await expect(page.getByText('A person was requested').first()).toBeVisible();
    await shot(page, 'admin-list');
    await page.goto(`/admin/sponsors?id=${id}`);
    const needed = page.getByRole('region', { name: 'Action needed' });
    await expect(needed).toContainText('They asked us to add a person.');
    await needed.getByRole('button', { name: 'See the request' }).press('Enter');
    await expect(page.getByRole('heading', { name: 'Requested people' })).toBeFocused();

    const block = requested(page);
    const item = block.getByRole('listitem');
    await expect(item).toContainText('Felix Finance');
    await expect(item).toContainText('felix@acme.example');
    await expect(item).toContainText('What for: Invoices');
    await expect(item).toContainText('Asked by Grace Hopper, ');
    await expect(block).toContainText('Declining emails nobody. Write to the person who asked if they should know.');
    await expect(item.getByRole('combobox', { name: 'Role' })).toHaveValue('other');
    await expect(item.getByRole('checkbox', { name: 'Email them how to sign in' })).toBeChecked();
    expect(await axe(page)).toEqual([]);
    await shot(page, 'admin-request', page.getByRole('region', { name: 'Contacts' }));

    await item.getByRole('combobox', { name: 'Role' }).selectOption('billing');
    await item.getByRole('button', { name: 'Add', exact: true }).dblclick();
    await expect(block.getByRole('status')).toHaveText('Felix Finance added. Sign-in email sent to felix@acme.example.');
    await expect(block.getByRole('status')).toBeFocused();
    await expect(item).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Contacts' })).toContainText('felix@acme.example');
    await expect(page.getByText('They asked us to add a person.')).toHaveCount(0);
    expect(await store.contactByEmail('felix@acme.example')).toMatchObject({ sponsorId: id, role: 'billing' });
    expect(w.emails.map((e) => e.to)).toEqual([['felix@acme.example']]);
    expect(await axe(page)).toEqual([]);
    await shot(page, 'admin-added', page.getByRole('region', { name: 'Contacts' }));
  });

  test('without the email, declined, already a contact, and an email of another sponsor', async ({ page }) => {
    const { store, id, ask, w } = await acme(page);
    await store.create(api.newSponsor({ companyName: 'Globex' }), { email: 'hank@globex.example', name: 'Hank', role: 'primary' }, BOARD);
    await ask('Hank', 'hank@globex.example');
    await ask('Felix', 'felix@acme.example');
    await ask('Mia', 'mia@acme.example');
    await ask('Bob', 'bob@acme.example');
    await page.goto(`/admin/sponsors?id=${id}`);
    const block = requested(page);
    const item = (email: string) => block.getByRole('listitem').filter({ hasText: email });
    await expect(block.getByRole('listitem')).toHaveCount(4);

    await item('hank@').getByRole('button', { name: 'Add', exact: true }).click();
    await expect(item('hank@').getByRole('alert')).toHaveText('That email already belongs to another sponsor. The request stays open.');
    expect(await axe(page)).toEqual([]);
    await shot(page, 'admin-conflict', block);

    await item('felix@').getByRole('checkbox').uncheck();
    await item('felix@').getByRole('button', { name: 'Add', exact: true }).click();
    await expect(block.getByRole('status')).toHaveText('Felix added. Nothing was emailed.');
    await item('mia@').getByRole('button', { name: 'Decline' }).press('Enter');
    await expect(block.getByRole('status')).toHaveText('Declined. Nobody was emailed about Mia.');
    await expect(block.getByRole('status')).toBeFocused();
    expect(w.emails).toEqual([]);

    await expect(item('bob@')).toContainText('Already a contact');
    await expect(item('bob@').getByRole('combobox')).toHaveCount(0);
    await item('bob@').getByRole('button', { name: 'Mark as added' }).click();
    await expect(block.getByRole('status')).toHaveText('Bob was a contact already. Sign-in email sent to bob@acme.example.');
    expect(await store.contactByEmail('bob@acme.example')).toMatchObject({ role: 'billing', name: 'Bob Builder' });
    expect((await store.openContactRequests(id)).map((r) => r.email)).toEqual(['hank@globex.example']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });

  test('an ended sponsorship can only decline', async ({ page }) => {
    const { store, id, ask } = await acme(page);
    await ask('Felix', 'felix@acme.example');
    await store.transition(id, { to: 'ended', actor: BOARD, reason: 'cancelled' });
    await page.goto(`/admin/sponsors?id=${id}`);
    await expect(requested(page).getByRole('button')).toHaveText(['Decline']);
    await expect(page.getByText('A person was requested')).toHaveCount(0);
  });
});
