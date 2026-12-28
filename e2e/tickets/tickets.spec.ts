import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { NOW, SANE_PORT } from './seeds.ts';

/** What the fake Sane holds now. */
interface State {
  tickets: { token: string; event: string; name: string; email: string; status: string; answers: { value: unknown }[] }[];
  places: { token: string; event: string; email: string; status: string }[];
  orders: { token: string; reference: string; buyer: { email: string }; status: string }[];
}
const sane = async (page: Page, act = 'state', token = ''): Promise<State> => (await page.request.get(`http://127.0.0.1:${SANE_PORT}/__test/${act}/${token}`)).json();
const lastBit = (url: string) => decodeURIComponent(new URL(url).pathname.split('/').at(-1)!);

/** One address per test, so the limits per visitor do not add up over the suite. */
let visitor = Math.floor(Math.random() * 60_000);
test.beforeEach(async ({ page }, info) => {
  visitor += 1;
  await page.setExtraHTTPHeaders({ 'x-nf-client-connection-ip': `10.${info.project.name === 'mobile' ? 1 : 2}.${(visitor >> 8) & 255}.${visitor & 255}` });
  await page.clock.setFixedTime(new Date(NOW));
});

const tickets = (page: Page) => page.getByRole('region', { name: 'Tickets', exact: true });
async function openTickets(page: Page, path: string) {
  await page.goto(path);
  await page.locator('#tickets').scrollIntoViewIfNeeded();
  await expect(tickets(page).getByText('Loading the tickets')).toHaveCount(0);
  return tickets(page);
}
const accessible = async (page: Page) =>
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([]);
/** Signed in for this browser only: the accounts need a database, which has its own tests. */
const session = (page: Page, email: string | null) =>
  page.route('**/api/tickets/session', (r) => r.fulfill({ json: { ok: true, session: { email, signIn: true, withSane: false } } }));

test('gets a free ticket with a friend, changes an answer, and cancels', async ({ page }, info) => {
  const email = `ada.${info.project.name}.${Date.now()}@example.com`;
  await page.goto('/events/2026-11-forms-types');
  // The page's own button leads to the form, and nowhere else.
  await expect(page.getByRole('link', { name: 'Get a free ticket' }).first()).toHaveAttribute('href', '/events/2026-11-forms-types#tickets');
  await page.getByRole('link', { name: 'Get a free ticket' }).first().click();
  await expect(page.getByRole('heading', { name: 'Tickets', exact: true })).toBeInViewport();
  // Not under the sticky header.
  expect(
    await page.getByRole('heading', { name: 'Tickets', exact: true }).evaluate((h) => {
      const { left, top, height } = h.getBoundingClientRect();
      return h.contains(document.elementFromPoint(left + 2, top + height / 2));
    }),
  ).toBe(true);
  const form = await openTickets(page, '/events/2026-11-forms-types');
  await expect(form.getByText(/Free\. \d+ seats left\./)).toBeVisible();

  await form.getByRole('button', { name: 'Get a free ticket' }).click();
  await expect(form.getByText('Add your name.')).toBeVisible();
  await expect(form.getByText('Answer this question.')).toBeVisible();
  await expect(form.getByLabel('Name', { exact: true })).toBeFocused();

  await form.getByLabel('Name', { exact: true }).fill('Ada Muster');
  await form.getByLabel('Email', { exact: true }).fill(email);
  await form.getByLabel('What do you eat?').selectOption('Vegan');
  await form.getByRole('button', { name: 'Bring a friend' }).click();
  const friend = form.getByRole('group', { name: 'Friend 1' });
  await friend.getByLabel('Their name').fill('Bo Beispiel');
  await friend.getByLabel('What do you eat?').selectOption('Everything');
  await accessible(page);
  await form.getByRole('button', { name: 'Get 2 free tickets' }).click();

  await expect(form.getByRole('heading', { name: 'You have a ticket.' })).toBeVisible();
  await expect(form.getByText(`Bo Beispiel’s ticket went to ${email}.`)).toBeVisible();
  await form.getByRole('link', { name: 'See your ticket' }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Forms and types' })).toBeVisible();
  await expect(page.getByRole('img', { name: 'QR code of your ticket' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Bo Beispiel' })).toBeVisible();
  await accessible(page);
  const token = lastBit(page.url());
  await expect(page.getByLabel('What do you eat?')).toHaveValue('Vegan');
  await page.getByLabel('What do you eat?').selectOption('Vegetarian');
  await page.getByRole('button', { name: 'Save your answers' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  expect((await sane(page)).tickets.find((t) => t.token === token)!.answers[0]!.value).toBe('Vegetarian');

  const ics = await page.request.get(`${page.url()}/calendar.ics`);
  expect(ics.headers()['content-type']).toContain('text/calendar');
  expect(await ics.text()).toContain('BEGIN:VCALENDAR');

  await page.getByRole('button', { name: 'Cancel my ticket' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Keep my ticket' }).click();
  expect((await sane(page)).tickets.find((t) => t.token === token)!.status).toBe('issued');
  await page.getByRole('button', { name: 'Cancel my ticket' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect(page.getByText('This ticket is cancelled, so it does not open the door any more.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel my ticket' })).toHaveCount(0);
});

test('keeps ticket links out of caches, referrers, frames, search and analytics', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  const res = await page.goto('/tickets/ticket.not-a-real-one');
  expect(res!.status()).toBe(404);
  expect(res!.headers()).toMatchObject({ 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow', 'x-frame-options': 'DENY' });
  expect(await page.content()).not.toContain('not-a-real-one');
  expect(requests.filter((u) => !u.startsWith('http://localhost') && !u.startsWith('data:'))).toEqual([]);
});

test('sends the same attempt again after a lost answer, and gets one ticket', async ({ page }, info) => {
  const email = `twice.${info.project.name}.${Date.now()}@example.com`;
  const keys: string[] = [];
  await page.route('**/api/tickets/register', async (r) => {
    keys.push(r.request().headers()['idempotency-key']!);
    if (keys.length > 1) return r.continue();
    await r.fetch(); // Sane has it, and the answer never arrives.
    return r.abort();
  });
  const form = await openTickets(page, '/events/2026-11-forms-types');
  await form.getByLabel('Name', { exact: true }).fill('Ada Muster');
  await form.getByLabel('Email', { exact: true }).fill(email);
  await form.getByLabel('What do you eat?').selectOption('Vegan');
  await form.getByRole('button', { name: 'Get a free ticket' }).click();
  await expect(form.getByRole('alert')).not.toBeEmpty();
  await form.getByRole('button', { name: 'Get a free ticket' }).click();
  await expect(form.getByRole('heading', { name: 'You have a ticket.' })).toBeVisible();
  expect(keys[1]).toBe(keys[0]);
  expect((await sane(page)).tickets.filter((t) => t.email === email)).toHaveLength(1);
});

test('the last seat goes, someone waits, and takes the seat held for them', async ({ page }, info) => {
  const slug = `last-seat-${info.project.name}`;
  const form = await openTickets(page, `/events/${slug}`);
  await expect(form.getByText('Free. 1 seat left.')).toBeVisible();
  // Someone else is faster.
  const event = (await (await page.request.get(`/api/tickets/events/${slug}`)).json()) as { event: { ticketTypes: { id: string }[] } };
  const other = await page.request.post('/api/tickets/register', {
    headers: { origin: new URL(page.url()).origin, 'idempotency-key': crypto.randomUUID() },
    data: { event: slug, ticketTypeId: event.event.ticketTypes[0]!.id, name: 'Quick One', email: 'quick@example.com' },
  });
  expect(other.status()).toBe(200);

  const email = `wait.${info.project.name}@example.com`;
  await form.getByLabel('Name', { exact: true }).fill('Ada Muster');
  await form.getByLabel('Email', { exact: true }).fill(email);
  await form.getByRole('button', { name: 'Get a free ticket' }).click();
  await expect(form.getByText('Free. Every seat is taken.')).toBeVisible();
  await expect(form.getByText(/we email the next person in line and hold it for 12 hours/)).toBeVisible();
  await form.getByLabel('Name', { exact: true }).fill('Ada Muster');
  await form.getByLabel('Email', { exact: true }).fill(email);
  await form.getByRole('button', { name: 'Join the waiting list' }).click();
  await expect(form.getByRole('heading', { name: 'Check your email.' })).toBeVisible();

  const { token } = (await sane(page)).places.find((p) => p.email === email)!;
  await page.goto(`/waiting-list/${token}`);
  await expect(page.getByText('You are number 1 in line.')).toBeVisible();
  await accessible(page);
  await sane(page, 'offer', token);
  await page.reload();
  await page.getByRole('button', { name: 'Take the seat' }).click();
  await expect(page.getByRole('img', { name: 'QR code of your ticket' })).toBeVisible();
  await page.goto(`/waiting-list/${token}`);
  await expect(page.getByRole('link', { name: 'See your ticket' })).toBeVisible();
});

test('asks for a sign-in when an event needs one, and then uses that email', async ({ page }) => {
  await session(page, null);
  await page.route('**/api/auth/sign-in/magic-link', (r) => r.fulfill({ json: { status: true } }));
  let form = await openTickets(page, '/events/members-evening');
  await expect(form.getByRole('heading', { name: 'Sign in to get your ticket' })).toBeVisible();
  await form.getByLabel('Email').fill('ada@example.com');
  const asked = page.waitForRequest('**/api/auth/sign-in/magic-link');
  await form.getByRole('button', { name: 'Email me a sign-in link' }).click();
  expect((await asked).postDataJSON()).toEqual({
    email: 'ada@example.com',
    callbackURL: '/events/members-evening?signed-in=1',
    errorCallbackURL: '/events/members-evening?signed-in=1&link=invalid',
  });
  await expect(form.getByText('Check your email')).toBeVisible();

  await page.unroute('**/api/tickets/session');
  await session(page, 'ada@example.com');
  form = await openTickets(page, '/events/members-evening?signed-in=1');
  await expect(page).toHaveURL(/\/events\/members-evening#tickets$/);
  await expect(form.getByLabel('Email')).toBeDisabled();
  await expect(form.getByLabel('Email')).toHaveValue('ada@example.com');
});

test('buys a workshop seat with a discount code', async ({ page }, info) => {
  const email = `buyer.${info.project.name}.${Date.now()}@example.com`;
  // Stripe's script, played by the test: it shows what it was given.
  await page.route('https://js.stripe.com/**', (r) =>
    r.fulfill({
      contentType: 'text/javascript',
      body: `window.Stripe = (key, o) => ({ createEmbeddedCheckoutPage: async ({ fetchClientSecret }) => { const s = await fetchClientSecret(); return { mount: (el) => { el.textContent = ['Stripe', key, o.stripeAccount, s].join(' '); }, destroy() {} }; } });`,
    }),
  );
  const loaded: string[] = [];
  page.on('request', (r) => r.url().startsWith('https://js.stripe.com') && loaded.push(r.url()));
  const form = await openTickets(page, '/events/hooks-in-depth');
  await expect(form.getByText(/CHF 49\.50\. \d+ seats left\./)).toBeVisible();
  await form.getByLabel('Name', { exact: true }).fill('Ada Muster');
  await form.getByLabel('Email', { exact: true }).fill(email);
  await form.getByLabel('How many tickets').selectOption('2');
  await expect(form.getByText('CHF 99')).toBeVisible();
  await form.getByLabel(/Discount code/).fill('friends');
  await form.getByRole('button', { name: 'Use this code' }).click();
  await expect(form.getByText('Code FRIENDS takes CHF 10 off.')).toBeVisible();
  await expect(form.getByText('CHF 89')).toBeVisible();
  await expect(form.getByText(/Sold by Test Association/)).toBeVisible();
  await accessible(page);
  expect(loaded).toEqual([]);
  await form.getByRole('button', { name: 'Reserve and pay' }).click();
  await expect(form.locator('[data-checkout]')).toHaveText(/^Stripe pk_\S+ acct_fake cs_test_secret$/);
  expect(loaded).toHaveLength(1);

  const order = (await sane(page)).orders.find((o) => o.buyer.email === email)!;
  // Back from Stripe before Sane has heard of the payment, and then it has.
  await sane(page, 'pay', order.token);
  await page.goto(`/orders/return/${order.reference}`);
  await expect(page).toHaveURL(new RegExp(`/orders/${order.token}$`));
  await expect(page.getByRole('heading', { name: 'Paid. Your tickets are ready.' })).toBeVisible();
  await expect(page.getByRole('list').filter({ hasText: 'Ada Muster' }).getByRole('listitem')).toHaveCount(2);
  await accessible(page);
});

test('gives the seats back when someone stops paying', async ({ page }, info) => {
  const email = `stop.${info.project.name}.${Date.now()}@example.com`;
  await page.route('https://js.stripe.com/**', (r) => r.abort());
  const form = await openTickets(page, '/events/hooks-in-depth');
  await form.getByLabel('Name', { exact: true }).fill('Ada Muster');
  await form.getByLabel('Email', { exact: true }).fill(email);
  await form.getByRole('button', { name: 'Reserve and pay' }).click();
  await expect(form.getByText(/The payment form did not load/)).toBeVisible();
  await form.getByRole('button', { name: 'Stop and give the seats back' }).click();
  await expect(form.getByText('The order ended. Nothing was charged, and the seats are free again.')).toBeVisible();
  expect((await sane(page)).orders.find((o) => o.buyer.email === email)!.status).toBe('expired');
});

test('lists the organisation’s events and leads Sane’s link names to them', async ({ page }) => {
  await page.goto('/events');
  await expect(page.getByRole('link', { name: /Hooks in depth/ }).first()).toBeVisible();
  await page.goto('/events/forms-and-types');
  await expect(page).toHaveURL(/\/events\/2026-11-forms-types$/);
});

test('my tickets says when it cannot be used, and never that there are none', async ({ page }) => {
  await page.goto('/tickets');
  await expect(page.getByRole('heading', { level: 1, name: 'Your tickets' })).toBeVisible();
  await expect(page.getByText('Signing in is not available right now.')).toBeVisible();
  await expect(page.getByText(/no tickets/)).toHaveCount(0);
  await accessible(page);
});

for (const path of ['/tickets', '/events/2026-11-forms-types', '/events/hooks-in-depth'])
  test(`${path} does not scroll sideways at 320 px`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto(path);
    await page
      .locator('#tickets')
      .scrollIntoViewIfNeeded({ timeout: 2_000 })
      .catch(() => {});
    await page.waitForLoadState('networkidle');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
