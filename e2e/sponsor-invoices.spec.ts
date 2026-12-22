/**
 * "Your card details and invoices" on /partners/account: every state, the download, and that no
 * one-time sponsor is sent to Stripe's portal. The API is answered here, in the shapes of
 * apps/web/src/pages/api/sponsorship/invoices and card.ts; the handlers have their own tests.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { AGREEMENT } from '../packages/sponsorship/src/agreement.ts';

const ACCOUNT = '/partners/account';
const NO_VAT = 'No VAT is charged. The Swiss JavaScript Group is not registered for VAT.';

const sponsor = (over: object = {}) => ({
  id: 's-1',
  companyName: 'Acme AG',
  legalName: null,
  billingAddress: null,
  vatId: null,
  website: null,
  tier: 'friend',
  tierName: 'Community Friend',
  benefits: [],
  cycle: 'once',
  cycleLabel: 'One-time',
  feeLabel: 'CHF 500 for one meetup',
  pricePerMeetup: null,
  meetups: [{ eventId: 'dec', title: 'December meetup', date: '2026-12-09' }],
  paymentMode: 'card',
  paymentLabel: 'By card',
  status: 'active',
  statusLabel: 'active',
  endedReason: null,
  startedAt: '2026-11-18',
  paidUntil: '2026-12-10',
  paidThrough: '2026-12-09',
  endsAt: null,
  lastDay: null,
  hasStripeCustomer: true,
  hasSubscription: false,
  hasContract: true,
  source: 'invited',
  ...over,
});
const RECURRING = { cycle: 'yearly', cycleLabel: 'Yearly', meetups: [], hasSubscription: true, paidUntil: '2027-11-18', paidThrough: '2027-11-17' };
const invoice = (over: object = {}) => ({
  id: 'in_1',
  kind: 'invoice',
  number: 'ACME-0001',
  date: '2026-11-18',
  what: 'Sponsorship of December meetup (9th December 2026)',
  amount: 'CHF 500.00',
  file: 'pdf',
  refunded: null,
  fullyRefunded: false,
  credited: null,
  ...over,
});
const PAID = { kind: 'paid', brand: 'Visa', last4: '4242', on: '18th November 2026' };
const RENEWAL = { kind: 'renewal', brand: 'Visa', last4: '4242', expires: '08/2028' };

type Answer = { status?: number; json: object };
const listOf = (...invoices: object[]): Answer => ({ json: { ok: true, invoices, more: false } });

/** INVOICE_SHOTS=<dir> also saves screenshots of the block there. */
const shot = async (page: Page, name: string) => {
  if (process.env.INVOICE_SHOTS) await block(page).screenshot({ path: `${process.env.INVOICE_SHOTS}/${name}-${page.viewportSize()!.width}.png` });
};
const axe = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
const block = (page: Page) => page.getByRole('region', { name: 'Your card details and invoices' });

async function open(
  page: Page,
  { s = {}, invoices = listOf(), card = { json: { ok: true, card: PAID } } }: { s?: object; invoices?: Answer | (() => Answer); card?: Answer | (() => Answer) } = {},
) {
  const answer = (a: Answer | (() => Answer)) => (typeof a === 'function' ? a() : a);
  await page.route('**/api/sponsorship/**', (r) => r.fulfill({ json: { ok: true, once: false, checked: true, meetups: [], raffles: [] } }));
  await page.route('**/api/sponsorship/me', (r) =>
    r.fulfill({
      json: {
        ok: true,
        email: 'ana@acme.example',
        agreementVersion: AGREEMENT.version,
        contact: { id: 'c-1', name: 'Ana Muster', email: 'ana@acme.example', role: 'primary', hasAccount: true, pending: false, addedBy: null },
        sponsor: sponsor(s),
        agreements: [],
        logos: [],
        contracts: [],
        pendingChange: null,
        signedCurrent: true,
        signer: null,
        invitation: null,
      },
    }),
  );
  await page.route('**/api/sponsorship/invoices', (r) => r.fulfill(answer(invoices)));
  await page.route('**/api/sponsorship/card', (r) => r.fulfill(answer(card)));
  await page.goto(ACCOUNT);
}

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (e) => expect.soft(e.message, 'no error on the page').toBeNull());
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00+01:00'));
});

test('paid by payment link: the card it was paid with, the invoice with its download, and no way to Stripe', async ({ page }) => {
  await open(page, { invoices: listOf(invoice()) });
  const b = block(page);
  await expect(b).toContainText('Paid with Visa ending in 4242 on 18th November 2026');
  await expect(b.getByRole('listitem')).toContainText(['Invoice ACME-0001']);
  await expect(b).toContainText('Sponsorship of December meetup (9th December 2026)');
  await expect(b).toContainText('18th November 2026, CHF 500.00');
  await expect(b).toContainText(NO_VAT);
  await expect(b.getByRole('button', { name: /card/i })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/card and receipts/i);
  expect(await axe(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await shot(page, 'link-paid');

  await page.route('**/api/sponsorship/invoices/in_1', (r) =>
    r.fulfill({ contentType: 'application/pdf', headers: { 'content-disposition': 'attachment; filename="ZurichJS-invoice-ACME-0001.pdf"' }, body: '%PDF-1.7' }),
  );
  const saved = page.waitForEvent('download');
  await b.getByRole('button', { name: 'Download Invoice ACME-0001, 18th November 2026' }).press('Enter');
  expect((await saved).suggestedFilename()).toBe('ZurichJS-invoice-ACME-0001.pdf');
  await expect(b.getByRole('button', { name: /^Download/ })).toBeEnabled();
});

test('a download that fails says so next to its invoice, and works when tried again', async ({ page }) => {
  await open(page, { invoices: listOf(invoice(), invoice({ id: 'in_2', number: 'ACME-0002', what: 'Raffle add-on: Keyboard', refunded: 'CHF 120.00' })) });
  let n = 0;
  await page.route('**/api/sponsorship/invoices/in_2', (r) =>
    n++
      ? r.fulfill({ contentType: 'application/pdf', body: '%PDF-1.7' })
      : r.fulfill({ status: 502, json: { ok: false, error: 'We couldn’t prepare your invoice right now. Try again.' } }),
  );
  await block(page).getByText('Show all invoices (2)').click();
  const row = block(page).getByRole('list', { name: 'Earlier invoices' }).getByRole('listitem').first();
  await expect(row).toContainText('CHF 120.00 refunded');
  await row.getByRole('button', { name: /^Download/ }).click();
  await expect(row.getByRole('alert')).toHaveText('We couldn’t prepare your invoice right now. Try again.');
  expect(await axe(page)).toEqual([]);
  const saved = page.waitForEvent('download');
  await row.getByRole('button', { name: /^Download/ }).click();
  await saved;
  await expect(row.getByRole('alert')).toHaveCount(0);
});

test('loading, none yet, and no access each say so', async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await open(page);
  await page.route('**/api/sponsorship/invoices', async (r) => {
    await held;
    await r.fulfill(listOf());
  });
  await page.reload();
  await expect(block(page).getByRole('status').filter({ hasText: 'Loading the invoices…' })).toBeVisible();
  release();
  await expect(block(page)).toContainText('No invoices yet. Each one shows here after the payment.');
  await expect(block(page)).toContainText(NO_VAT);
  expect(await axe(page)).toEqual([]);
  await shot(page, 'empty');

  const refused = { status: 403, json: { ok: false, error: 'Only the people on a sponsorship can see this. Ask a colleague, or write to us.' } };
  await open(page, { invoices: refused, card: refused });
  await expect(block(page).getByText('Only the people on a sponsorship can see this.')).toHaveCount(1);
  await expect(block(page).getByRole('button')).toHaveCount(0);
});

test('a failed load keeps the rest of the page, and each part loads again on its own', async ({ page }) => {
  let invoices = 0;
  let card = 0;
  const failed = (error: string) => ({ status: 502, json: { ok: false, error } });
  await open(page, {
    invoices: () => (invoices++ ? listOf(invoice()) : failed('We couldn’t load your invoices right now. Try again, or write to hello@zurichjs.com.')),
    card: () => (card++ ? { json: { ok: true, card: PAID } } : failed('We couldn’t load your card details right now. Try again, or write to hello@zurichjs.com.')),
  });
  const b = block(page);
  await expect(b.getByRole('alert')).toContainText('We couldn’t load your invoices right now.');
  await expect(b.getByRole('status')).toContainText('We couldn’t load your card details right now.');
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await shot(page, 'failed');
  await b.getByRole('button', { name: 'Try again' }).click();
  await expect(b).toContainText('Invoice ACME-0001');
  await expect(b.getByRole('status')).toContainText('We couldn’t load your card details');
  await b.getByRole('button', { name: 'Load the card again' }).click();
  await expect(b).toContainText('Paid with Visa ending in 4242');
});

test('no PDF yet, a receipt instead of an invoice, and neither', async ({ page }) => {
  const receipt = { kind: 'receipt', number: null, what: 'ZurichJS sponsorship' };
  await open(page, {
    invoices: listOf(invoice({ file: null }), invoice({ id: 'cs_1', ...receipt, file: 'receipt' }), invoice({ id: 'cs_2', ...receipt, file: null })),
    card: { json: { ok: true, card: { kind: 'unknown' } } },
  });
  await block(page).getByText('Show all invoices (3)').click();
  const rows = block(page).locator('li:has(> details)');
  await expect(rows.nth(0)).toContainText('The PDF is not ready yet. Look again in a few minutes.');
  await expect(rows.nth(2)).toContainText('There is no invoice or receipt for this payment. Write to us and we sort it out.');
  for (const i of [0, 2]) await expect(rows.nth(i).getByRole('button')).toHaveCount(0);
  await expect(block(page)).toContainText('We can’t show the card here.');
  expect(await axe(page)).toEqual([]);
  await page.route('**/api/sponsorship/invoices/cs_1', (r) => r.fulfill({ json: { ok: true, receiptUrl: 'https://pay.stripe.com/receipts/1' } }));
  await page.route('https://pay.stripe.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>Receipt</title>' }));
  await rows
    .nth(1)
    .getByRole('button', { name: /^Open Receipt/ })
    .click();
  await expect(page).toHaveURL('https://pay.stripe.com/receipts/1');
});

test('recurring by card: the card of the next renewal and one button to change it', async ({ page }) => {
  await open(page, { s: RECURRING, invoices: listOf(invoice()), card: { json: { ok: true, card: RENEWAL } } });
  await expect(block(page)).toContainText('Visa ending in 4242, expires 08/2028');
  let asked: unknown;
  await page.route('**/api/sponsorship/portal', (r) => {
    asked = r.request().postDataJSON();
    return r.fulfill({ status: 503, json: { ok: false, error: 'Your card can’t be changed right now. Write to hello@zurichjs.com.' } });
  });
  await block(page).getByRole('button', { name: 'Change your card' }).press('Enter');
  await expect(block(page).getByRole('alert')).toContainText('Your card can’t be changed right now.');
  expect(asked).toEqual({ cardOnly: true });
  expect(await axe(page)).toEqual([]);

  // After a failed payment the button at the top does it, and is not offered twice.
  await open(page, { s: { ...RECURRING, status: 'past_due' }, invoices: listOf(invoice()), card: { json: { ok: true, card: RENEWAL } } });
  await expect(page.getByRole('button', { name: 'Update your card' })).toBeVisible();
  await expect(block(page).getByRole('button', { name: 'Change your card' })).toHaveCount(0);
});

test('bank transfer, an ended sponsorship, and one that starts again keep their invoices', async ({ page }) => {
  await open(page, {
    s: { paymentMode: 'manual', paymentLabel: 'By bank transfer to ZurichJS', hasStripeCustomer: false },
    card: { json: { ok: true, card: { kind: 'transfer' } } },
  });
  await expect(block(page)).toContainText('Paid by bank transfer');
  await open(page, { s: { status: 'ended', endedReason: 'completed' }, invoices: listOf(invoice()) });
  await expect(block(page).getByRole('button', { name: /^Download/ })).toBeVisible();
  await open(page, { s: { status: 'pending', startedAt: null, paidUntil: null, paidThrough: null }, invoices: listOf(invoice()) });
  await expect(page.getByRole('button', { name: /^Download Invoice/ })).toBeVisible();
  await open(page, { s: { status: 'pending', startedAt: null, paidUntil: null, paidThrough: null } });
  await expect(page.getByRole('heading', { name: 'Invoices' })).toHaveCount(0);
});
