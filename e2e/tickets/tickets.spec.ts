import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { NOW, SANE_PORT } from './seeds.ts';

/** What the fake Sane holds now. */
interface State {
  tickets: { token: string; event: string; name: string; email: string; status: string; answers: { value: unknown }[] }[];
  places: { token: string; event: string; email: string; status: string }[];
  orders: { token: string; reference: string; buyer: { email: string }; status: string; lines: { quantity: number }[]; code: string | null }[];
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
const session = (page: Page, email: string | null, tellsSane = true, withSane = false) =>
  page.route('**/api/tickets/session', (r) => r.fulfill({ json: { ok: true, session: { email, signIn: true, withSane, tellsSane } } }));

/** Stripe's script, played by the test: it shows what it was given. */
const stripe = (page: Page) =>
  page.route('https://js.stripe.com/**', (r) =>
    r.fulfill({
      contentType: 'text/javascript',
      body: `window.Stripe = (key, o) => ({ createEmbeddedCheckoutPage: async ({ fetchClientSecret }) => { const s = await fetchClientSecret(); return { mount: (el) => { el.textContent = ['Stripe', key, o.stripeAccount, s].join(' '); }, destroy() {} }; } });`,
    }),
  );
const unique = (who: string, info: TestInfo) => `${who}.${info.project.name}.${Date.now()}@example.com`;
/** Fills in the form of a priced event, up to the button that reserves. */
async function wantsToBuy(page: Page, email: string, slug = 'hooks-in-depth') {
  await stripe(page);
  const form = await openTickets(page, `/events/${slug}`);
  await form.getByLabel('Name', { exact: true }).fill('Ada Muster');
  await form.getByLabel('Email', { exact: true }).fill(email);
  return form;
}
/** Reserves, and answers the order as Sane has it: not paid yet. */
async function reserves(page: Page, email: string) {
  const form = await wantsToBuy(page, email);
  await form.getByRole('button', { name: 'Reserve and pay' }).click();
  await expect(form.locator('[data-checkout]')).toHaveText(/^Stripe /);
  const orders = await ordersOf(page, email);
  return { form, order: orders.at(-1)! };
}
const ordersOf = async (page: Page, email: string) => (await sane(page)).orders.filter((o) => o.buyer.email === email);
const PAID = { name: 'Paid. Your tickets are ready.' };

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
  const before = Number((await form.getByText(/Free\. \d+ seats left\./).textContent())!.match(/\d+/)![0]);

  await form.getByRole('button', { name: 'Get a free ticket' }).click();
  await expect(form.getByText('Add your name.')).toBeVisible();
  await expect(form.getByText('Answer this question.')).toBeVisible();
  await expect(form.getByLabel('Name', { exact: true })).toBeFocused();

  await form.getByLabel('Name', { exact: true }).fill('Ada Muster');
  await form.getByLabel('Email', { exact: true }).fill(email);
  await form.getByLabel('What do you eat?').selectOption('Vegan');
  await form.getByRole('button', { name: 'Bring a friend' }).click();
  await form.getByRole('button', { name: 'Bring another friend' }).click();
  await form.getByRole('button', { name: 'Take out friend 2' }).click();
  await expect(form.getByRole('button', { name: 'Bring another friend' })).toBeFocused();
  const friend = form.getByRole('group', { name: 'Friend 1' });
  await friend.getByLabel('Their name').fill('Bo Beispiel');
  await friend.getByLabel('What do you eat?').selectOption('Everything');
  await accessible(page);
  await form.getByRole('button', { name: 'Get 2 free tickets' }).click();

  await expect(form.getByRole('heading', { name: 'You have a ticket.' })).toBeVisible();
  await expect(form.getByText(`Bo Beispiel’s ticket went to ${email}.`)).toBeVisible();
  await expect(form.getByText(`Free. ${before - 2} seats left.`)).toBeVisible();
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
  await expect(page.getByRole('dialog').getByText('Bo Beispiel’s ticket stays valid.')).toBeVisible();
  // Enter twice must not cancel: the safe choice has the focus.
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Keep my ticket' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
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
  // It says what happened, and nothing has to be typed again.
  const lost = form.getByRole('status').filter({ hasText: 'The last seat was just taken.' });
  await expect(lost).toBeFocused();
  await expect(form.getByText(/we email the next person in line and hold it for 12 hours/)).toBeVisible();
  await expect(form.getByLabel('Name', { exact: true })).toHaveValue('Ada Muster');
  await expect(form.getByLabel('Email', { exact: true })).toHaveValue(email);
  await form.getByRole('button', { name: 'Join the waiting list' }).click();
  await expect(form.getByRole('heading', { name: 'Check your email.' })).toBeVisible();

  const { token } = (await sane(page)).places.find((p) => p.email === email)!;
  await page.goto(`/waiting-list/${token}`);
  await expect(page.getByText('You are number 1 in line.')).toBeVisible();
  await accessible(page);
  await sane(page, 'offer', token);
  await page.reload();
  // Leaving is asked about first, with the safe choice in focus.
  await page.getByRole('button', { name: 'Leave the waiting list' }).click();
  await expect(page.getByRole('dialog').getByText(/The seat held for you goes to the next person/)).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Keep my place' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await sane(page)).places.find((p) => p.token === token)!.status).toBe('offered');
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
  await form.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await expect(form.getByLabel('Email')).toBeFocused();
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

test('starts signing in with Sane again, once, when making an account there took too long', async ({ page }) => {
  await session(page, null, true, true);
  // Sane: the first two answers come too late, as when Better Auth's cookie is gone.
  const asked: unknown[] = [];
  const late = '/events/members-evening?signed-in=1&link=sane&error=state_mismatch';
  await page.route('**/api/auth/sign-in/social', (r) => {
    asked.push(r.request().postDataJSON());
    return r.fulfill({ json: { url: late } });
  });
  // Nobody began a sign-in here: a link to this address starts nothing.
  let form = await openTickets(page, late);
  await expect(form.getByText('That took too long. Try again.')).toBeVisible();
  expect(asked).toHaveLength(0);

  await form.getByRole('button', { name: 'Continue with Sane' }).click();
  await expect.poll(() => asked.length).toBe(2);
  form = page.locator('#tickets');
  await expect(form.getByText('That took too long. Try again.')).toBeVisible();
  await expect(form.getByRole('button', { name: 'Continue with Sane' })).toBeEnabled();
  const request = { provider: 'sane', callbackURL: '/events/members-evening?signed-in=1', errorCallbackURL: '/events/members-evening?signed-in=1&link=sane' };
  expect(asked).toEqual([request, request]);
});

test('sends someone who is signed in to Sane when this site cannot tell Sane who they are', async ({ page }) => {
  await session(page, 'ada@example.com', false);
  const form = await openTickets(page, '/events/members-evening');
  await expect(form.getByRole('link', { name: /Get your ticket on Sane/ })).toHaveAttribute('href', /^http:\/\/127\.0\.0\.1:\d+\/events\/.+\/members-evening$/);
  await expect(form.getByRole('button', { name: 'Get a free ticket' })).toHaveCount(0);
});

test('buys a workshop seat with a discount code', async ({ page }, info) => {
  const email = unique('buyer', info);
  const loaded: string[] = [];
  page.on('request', (r) => r.url().startsWith('https://js.stripe.com') && loaded.push(r.url()));
  const form = await wantsToBuy(page, email);
  await expect(form.getByText(/CHF 49\.50\. \d+ seats left\./)).toBeVisible();
  await form.getByLabel('How many tickets').selectOption('2');
  await expect(form.getByText('CHF 99')).toBeVisible();
  await form.getByLabel(/Discount code/).fill('friends');
  await form.getByRole('button', { name: 'Use this code' }).click();
  const applied = form.getByText('Code FRIENDS takes CHF 10 off.');
  await expect(applied).toBeFocused();
  await expect(form.getByText('CHF 89')).toBeVisible();
  await expect(form.getByText(/Sold by Test Association, .*, Switzerland/)).toBeVisible();
  await form.getByRole('button', { name: 'Take it out' }).click();
  await expect(form.getByLabel(/Discount code/)).toBeFocused();
  await expect(form.getByText('CHF 99')).toBeVisible();
  await form.getByLabel(/Discount code/).fill('friends');
  await form.getByRole('button', { name: 'Use this code' }).click();
  await expect(applied).toBeVisible();
  await accessible(page);
  expect(loaded).toEqual([]);
  await form.getByRole('button', { name: 'Reserve and pay' }).click();
  await expect(form.getByRole('heading', { name: 'Pay for your tickets' })).toBeFocused();
  await expect(form.locator('[data-checkout]')).toHaveText(/^Stripe pk_\S+ acct_fake cs_test_secret$/);
  expect(loaded).toHaveLength(1);

  // Back from Stripe before Sane has heard of the payment: the order is still open there.
  const [order] = await ordersOf(page, email);
  await page.goto(`/orders/return/${order!.reference}`);
  await expect(page.getByRole('heading', { name: 'We are confirming your payment' })).toBeVisible();
  await expect(page.getByText(/don’t pay again/)).toBeVisible();
  await expect(page.getByText(/Nothing was charged|not finished/)).toHaveCount(0);
  await expect(page.getByRole('link', { name: /pay/i })).toHaveCount(0);
  await accessible(page);
  await sane(page, 'complete', order!.token);
  await sane(page, 'pay', order!.token);
  await expect(page).toHaveURL(new RegExp(`/orders/${order!.token}$`));
  await expect(page.getByRole('heading', PAID)).toBeVisible();
  await expect(page.getByRole('list').filter({ hasText: 'Ada Muster' }).getByRole('listitem')).toHaveCount(2);
  // Two seats, two links people can tell apart.
  await expect(page.getByRole('link', { name: 'Ticket 1: Seat' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ticket 2: Seat' })).toBeVisible();
  await accessible(page);
  // A paid ticket says what happens when its holder can't come.
  await page.getByRole('link', { name: 'Ticket 1: Seat' }).click();
  await expect(page.getByRole('heading', { name: 'Can’t come?' })).toBeVisible();
  await expect(page.getByText(/No refunds\. If you can’t come/)).toBeVisible();
});

test('the page after paying in another browser waits for Sane too', async ({ page, browser }, info) => {
  const { order } = await reserves(page, unique('elsewhere', info));
  const other = await (await browser.newContext({ baseURL: info.project.use.baseURL })).newPage();
  await other.goto(`/orders/return/${order.reference}`);
  await expect(other.getByRole('heading', { name: 'We are confirming your payment' })).toBeVisible();
  await expect(other.getByText(/Nothing was charged|start again/)).toHaveCount(0);
  await sane(page, 'pay', order.token);
  await expect(other.getByRole('heading', { name: 'Paid, thank you' })).toBeVisible();
  await other.context().close();
});

test('someone back from TWINT without paying finds the way to the payment form', async ({ page }, info) => {
  const { order } = await reserves(page, unique('twint', info));
  await sane(page, 'twint', order.token);
  await page.goto(`/orders/return/${order.reference}`);
  await expect(page.getByRole('heading', { name: 'We are confirming your payment' })).toBeVisible();
  await page.getByRole('link', { name: 'Back to the payment form' }).click();
  await expect(page).toHaveURL(new RegExp(`/orders/${order.token}$`));
  await expect(page.locator('[data-checkout]')).toHaveText(/^Stripe /);
});

test('an order Sane is checking never reads as unpaid, whatever its status', async ({ page }, info) => {
  const { order } = await reserves(page, unique('review', info));
  await sane(page, 'review', order.token);
  for (const path of [`/orders/${order.token}`, `/orders/return/${order.reference}`]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: 'We are checking your payment' })).toBeVisible();
    await expect(page.getByText(/don’t pay again/)).toBeVisible();
    await expect(page.getByText(/Nothing was charged/)).toHaveCount(0);
  }
});

test('stopping right after paying shows the paid order', async ({ page }, info) => {
  const { form, order } = await reserves(page, unique('late-stop', info));
  // The page has not heard of the payment yet.
  await page.route('**/api/tickets/order-state', (r) => r.abort());
  await sane(page, 'pay', order.token);
  await form.getByRole('button', { name: 'Stop and give the seats back' }).click();
  await expect(page).toHaveURL(new RegExp(`/orders/${order.token}$`));
  await expect(page.getByRole('heading', PAID)).toBeVisible();
});

test('gives the seats back when someone stops paying, and reserves again', async ({ page }, info) => {
  const email = unique('stop', info);
  await page.route('https://js.stripe.com/**', (r) => r.abort());
  const form = await openTickets(page, '/events/hooks-in-depth');
  await form.getByLabel('Name', { exact: true }).fill('Ada Muster');
  await form.getByLabel('Email', { exact: true }).fill(email);
  await form.getByRole('button', { name: 'Reserve and pay' }).click();
  await expect(form.getByText(/The payment form did not load/)).toBeVisible();
  await form.getByRole('button', { name: 'Stop and give the seats back' }).click();
  await expect(form.getByRole('status').filter({ hasText: 'Nothing was charged, and the seats are free again.' })).toBeFocused();
  expect((await ordersOf(page, email)).map((o) => o.status)).toEqual(['expired']);

  // The same request is a new attempt now: the ended order must not come back.
  await expect(form.getByLabel('Name', { exact: true })).toHaveValue('Ada Muster');
  await form.getByRole('button', { name: 'Reserve and pay' }).click();
  await expect(form.getByRole('button', { name: 'Stop and give the seats back' })).toBeVisible();
  expect((await ordersOf(page, email)).map((o) => o.status)).toEqual(['expired', 'pending_payment']);
});

test('an order whose time ran out is not reserved again', async ({ page }, info) => {
  const email = unique('late', info);
  const { form, order } = await reserves(page, email);
  await sane(page, 'expire', order.token);
  await expect(form.getByText('The time to pay ran out.')).toBeVisible();
  await form.getByRole('button', { name: 'Reserve and pay' }).click();
  await expect(form.locator('[data-checkout]')).toHaveText(/^Stripe /);
  expect((await ordersOf(page, email)).map((o) => o.status)).toEqual(['expired', 'pending_payment']);
});

test('the total always belongs to the number of tickets picked', async ({ page }, info) => {
  const form = await wantsToBuy(page, unique('many', info));
  await form.getByLabel(/Discount code/).fill('friends');
  await form.getByRole('button', { name: 'Use this code' }).click();
  await expect(form.getByText('CHF 44.50')).toBeVisible();
  // The answer for two tickets comes after the one for three.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let first = true;
  await page.route('**/api/tickets/discount', async (r) => {
    if (first) {
      first = false;
      await held;
    }
    await r.continue();
  });
  await form.getByLabel('How many tickets').selectOption('2');
  await expect(form.getByText('Working out the total…')).toBeVisible();
  await expect(form.getByText('CHF 44.50')).toHaveCount(0);
  await form.getByLabel('How many tickets').selectOption('3');
  await expect(form.getByText('CHF 133.50')).toBeVisible();
  const late = page.waitForResponse('**/api/tickets/discount');
  release();
  await late;
  await expect(form.getByText('CHF 133.50')).toBeVisible();
  await expect(form.getByText('Code FRIENDS takes CHF 15 off.')).toBeVisible();
});

test('a typed discount code is used, and never ignored', async ({ page }, info) => {
  const email = unique('code', info);
  const form = await wantsToBuy(page, email);
  // Enter in its field uses it, and orders nothing.
  await form.getByLabel(/Discount code/).fill('nope');
  await form.getByLabel(/Discount code/).press('Enter');
  await expect(form.getByText('We don’t know this code. Check it and try again.')).toBeVisible();
  expect(await ordersOf(page, email)).toEqual([]);
  // Reserving with one that is not in yet puts it in and shows the new price first.
  await form.getByLabel(/Discount code/).fill('friends');
  await form.getByRole('button', { name: 'Reserve and pay' }).click();
  await expect(form.getByText('CHF 44.50')).toBeVisible();
  await expect(form.getByText(/Your code is in, so the total changed/)).toBeVisible();
  expect(await ordersOf(page, email)).toEqual([]);
  await form.getByRole('button', { name: 'Reserve and pay' }).click();
  await expect(form.locator('[data-checkout]')).toHaveText(/^Stripe /);
  expect(await ordersOf(page, email)).toMatchObject([{ code: 'FRIENDS' }]);
});

test('says so when the last ticket is sold while someone types', async ({ page }, info) => {
  const slug = `last-place-${info.project.name}`;
  const form = await wantsToBuy(page, unique('late', info), slug);
  const live = (await (await page.request.get(`/api/tickets/events/${slug}`)).json()) as {
    event: { ticketTypes: { id: string }[]; paid: { terms: { buyerTerms: string; privacyNotice: string } } };
  };
  const { buyerTerms, privacyNotice } = live.event.paid.terms;
  const other = await page.request.post('/api/tickets/order', {
    headers: { origin: new URL(page.url()).origin, 'idempotency-key': crypto.randomUUID() },
    data: {
      event: slug,
      name: 'Quick One',
      email: 'quick@example.com',
      lines: [{ ticketTypeId: live.event.ticketTypes[0]!.id, quantity: 1, unitPriceMinor: '4950', currency: 'CHF' }],
      terms: { buyerTerms, privacyNotice },
    },
  });
  expect(other.status()).toBe(200);
  await form.getByRole('button', { name: 'Reserve and pay' }).click();
  const lost = form.getByRole('status').filter({ hasText: 'The last ticket was just taken.' });
  await expect(lost).toBeFocused();
  await expect(lost).toContainText('Nothing was charged.');
});

test('text from Sane never runs as a script', async ({ page }) => {
  await page.goto('/events/script-evening');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Script </script><script>window.hacked = true</script>');
  expect(await page.evaluate(() => (window as unknown as { hacked?: boolean }).hacked)).toBeUndefined();
  const data = await page.locator('script[type="application/ld+json"]').textContent();
  expect(JSON.stringify(JSON.parse(data!))).toContain('window.hacked');
});

test('every past event of the organisation has an address', async ({ page }) => {
  for (const n of [1, 12]) {
    const res = await page.request.get(`/events/old-evening-${n}`, { maxRedirects: 0 });
    expect([res.status(), res.headers().location]).toEqual([302, `http://127.0.0.1:${SANE_PORT}/events/zurichjs-test/old-evening-${n}`]);
  }
});

test('an event only on Sane makes no promise about speakers, and leads to your tickets', async ({ page }) => {
  await session(page, null);
  const form = await openTickets(page, '/events/members-evening');
  await expect(page.getByText('Speakers are still being confirmed')).toHaveCount(0);
  await expect(page.getByText('You sign in first. Your ticket arrives by email.').first()).toBeVisible();
  await expect(form.getByRole('link', { name: 'Your tickets' })).toHaveAttribute('href', '/tickets');
  await page.goto('/events/hooks-in-depth');
  await expect(page.getByText('Tickets on sale').first()).toBeVisible();
  await expect(page.getByText('RSVP open')).toHaveCount(0);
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
