/**
 * Stripe's fee inside the price of a one-time sponsorship: what the board sets in "Meetups and price"
 * and in the invitation, and what it and the sponsor read (docs/domains/sponsorship/fees.md). The API is
 * mocked; its rules are in apps/web/test/sponsorship-fee-in-price.test.ts.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { AGREEMENT } from '../packages/sponsorship/src/agreement.ts';
import { bundleLabel } from '../packages/sponsorship/src/tiers.ts';

const API = '/api/membership/admin/sponsors';
const ID = '7d2f6a0e-5b1c-4f1e-9a53-2f0c8f1f0003';
const MEETUPS = [
  { id: 'dec', title: 'December meetup', date: '2026-12-10' },
  { id: 'jan', title: 'January meetup', date: '2027-01-13' },
];
const OPEN = {
  ok: true,
  gate: {
    open: true,
    policyVersion: '2026-11-30',
    tariff: {
      version: 'stripe-ch-international-2026-11',
      rateLabel: '3.25%',
      fixedLabel: 'CHF 0.30',
      ratePpm: 32_500,
      fixedMinor: 30,
      note: null,
      enteredAt: '2026-11-30T20:00:00Z',
    },
  },
};

/** A pending one-time sponsorship the board invited. */
const pending = (over: { pricePerMeetup: number | null; netPerMeetup: number | null; meetups?: string[] }, rest: Record<string, unknown> = {}) => {
  const meetups = MEETUPS.filter((m) => (over.meetups ?? ['dec']).includes(m.id)).map((m) => ({ eventId: m.id, title: m.title, date: m.date }));
  return {
    id: ID,
    companyName: 'Acme AG',
    legalName: null,
    billingAddress: null,
    vatId: null,
    website: null,
    tier: 'builder',
    tierName: 'Community Builder',
    benefits: ['Logo on zurichjs.com'],
    cycle: 'once',
    cycleLabel: 'One meetup',
    feeLabel: bundleLabel('builder', meetups.length, over.pricePerMeetup, over.netPerMeetup),
    pricePerMeetup: over.pricePerMeetup,
    netPerMeetup: over.netPerMeetup,
    meetups,
    paymentMode: 'card',
    paymentLabel: 'By card',
    status: 'pending',
    statusLabel: 'waiting for payment',
    endedReason: null,
    startedAt: null,
    paidUntil: null,
    paidThrough: null,
    endsAt: null,
    lastDay: null,
    hasStripeCustomer: false,
    hasSubscription: false,
    hasContract: true,
    source: 'invited',
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    paymentLinkUrl: null,
    partnerId: null,
    rafflesEnabled: false,
    notes: null,
    endRequestedAt: null,
    createdAt: '2026-11-18T09:00:00.000Z',
    ...rest,
  };
};

async function admin(page: Page, current: () => unknown, gate: unknown = OPEN) {
  const asked = { gate: 0 };
  await page.route('**/api/membership/admin/**', (r) => r.fulfill({ status: 404, json: { ok: false, error: 'Not in this test.' } }));
  await page.route('**/api/membership/admin/session', (r) => r.fulfill({ json: { ok: true, signedIn: true } }));
  await page.route('**/api/membership/admin/fees', (r) => {
    asked.gate++;
    return r.fulfill({ json: gate });
  });
  await page.route('**/api/membership/admin/partners', (r) => r.fulfill({ json: { ok: true, partners: [], open: {} } }));
  await page.route(`**${API}/meetups`, (r) => r.fulfill({ json: { ok: true, meetups: MEETUPS } }));
  await page.route(new RegExp(`${API}(\\?.*)?$`), (r) =>
    r.request().method() === 'GET'
      ? r.fulfill({
          json: { ok: true, sponsors: [{ ...(current() as object), attention: [] }], counts: { pending: 1, active: 0, past_due: 0, ending: 0, ended: 0 }, attentionLabels: {} },
        })
      : r.fallback(),
  );
  await page.route(`**${API}/${ID}`, (r) =>
    r.fulfill({ json: { ok: true, sponsor: current(), attention: [], contacts: [], agreements: [], logos: [], contracts: [], events: [], pendingChange: null } }),
  );
  return asked;
}

const axe = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-19T12:00:00+01:00'));
});

test('an existing pending sponsorship: the board sets what it receives, sees what the sponsor pays, and reads it afterwards', async ({ page }) => {
  let saved = pending({ pricePerMeetup: 600, netPerMeetup: null });
  const sent: unknown[] = [];
  const asked = await admin(page, () => saved);
  await page.route(`**${API}/${ID}/bundle`, (r) => {
    sent.push(r.request().postDataJSON());
    if (sent.length === 1)
      return r.fulfill({ status: 409, json: { ok: false, field: 'pricePerMeetup', error: 'The price changed since you checked it. Check the new one and save again.' } });
    saved = pending({ pricePerMeetup: 724, netPerMeetup: 700, meetups: ['dec', 'jan'] });
    return r.fulfill({ json: { ok: true, sponsor: saved } });
  });
  await page.goto(`/admin/sponsors?id=${ID}`);
  await page.getByRole('button', { name: 'Meetups and price' }).click();
  const form = page.getByRole('region', { name: 'Meetups and price' });
  const amount = form.getByLabel('Amount per meetup (CHF)');
  await expect(amount).toHaveValue('600');
  // Today's behaviour is the default.
  await expect(form.getByRole('radio', { name: 'ZurichJS absorbs it' })).toBeChecked();
  await expect(form).toContainText('CHF 600 for one meetup. Empty is the list price, CHF 700.');
  await expect(form).not.toContainText('You receive');

  await amount.fill('700');
  await form.getByRole('radio', { name: 'The sponsor pays it' }).check();
  await expect(form).toContainText('You receive CHF 700 per meetup. The sponsor pays CHF 724 (CHF 24 covers Stripe’s fee). Total for one meetup: CHF 724.');
  await expect(form).toContainText('Stripe’s payment page and receipt show the total as one line.');
  await form.getByRole('checkbox', { name: /January meetup/ }).check();
  await expect(form).toContainText('Total for 2 meetups: CHF 1’448.');
  // Empty is the list price, with the fee too.
  await amount.fill('');
  await expect(form).toContainText('You receive CHF 700 per meetup. The sponsor pays CHF 724');
  await amount.fill('99000');
  await form.getByRole('button', { name: 'Save meetups' }).click();
  await expect(form).toContainText('With Stripe’s fee, the price is above CHF 100’000.');
  expect(sent).toEqual([]);
  await amount.fill('700');
  await expect(form).not.toContainText('above CHF 100’000');
  expect(await axe(page)).toEqual([]);

  // Refused because the fee settings changed: they are read again.
  await form.getByRole('button', { name: 'Save meetups' }).click();
  await expect(form).toContainText('The price changed since you checked it.');
  await expect.poll(() => asked.gate).toBeGreaterThan(1);
  await form.getByRole('button', { name: 'Save meetups' }).click();
  await expect(page.getByText('Saved: CHF 1’448 for 2 meetups (CHF 724 each: CHF 700 + CHF 24 payment processing fee).')).toBeVisible();
  expect(sent.at(-1)).toEqual({ eventIds: ['dec', 'jan'], feePayer: 'sponsor', netPerMeetup: 700, pricePerMeetup: 724 });
  const summary = page.getByRole('region', { name: 'Summary' });
  await expect(summary).toContainText('CHF 724 per meetup: CHF 700 + CHF 24 payment processing fee');
  await expect(summary).toContainText('CHF 1’448 for 2 meetups');

  // Open again: the amount is what ZurichJS receives. Absorbing the fee is one choice away.
  await page.getByRole('button', { name: 'Meetups and price' }).click();
  await expect(amount).toHaveValue('700');
  await expect(form.getByRole('radio', { name: 'The sponsor pays it' })).toBeChecked();
  await form.getByRole('radio', { name: 'ZurichJS absorbs it' }).check();
  await form.getByRole('button', { name: 'Save meetups' }).click();
  await expect.poll(() => sent.at(-1)).toEqual({ eventIds: ['dec', 'jan'], feePayer: 'absorb', pricePerMeetup: 700 });
});

test('without the fee policy the form says so and ZurichJS absorbs the fee', async ({ page }) => {
  const sent: unknown[] = [];
  await admin(page, () => pending({ pricePerMeetup: null, netPerMeetup: null }), {
    ok: true,
    gate: { open: false, reason: 'Passing the fee on is not approved. ZurichJS covers the fees.' },
  });
  await page.route(`**${API}/${ID}/bundle`, (r) => {
    sent.push(r.request().postDataJSON());
    return r.fulfill({ json: { ok: true, sponsor: pending({ pricePerMeetup: null, netPerMeetup: null }) } });
  });
  await page.goto(`/admin/sponsors?id=${ID}`);
  await page.getByRole('button', { name: 'Meetups and price' }).click();
  const form = page.getByRole('region', { name: 'Meetups and price' });
  await expect(form).toContainText('Passing the fee on is not approved.');
  await expect(form.getByRole('radio')).toHaveCount(0);
  await form.getByRole('button', { name: 'Save meetups' }).click();
  await expect.poll(() => sent).toEqual([{ eventIds: ['dec'], feePayer: 'absorb', pricePerMeetup: null }]);
});

const SAVE = { name: 'Save meetups' };
async function openForm(page: Page, gate: (n: number) => Promise<unknown> | unknown, saved = pending({ pricePerMeetup: 724, netPerMeetup: 700 }), meetups = MEETUPS) {
  const sent: unknown[] = [];
  await admin(page, () => saved);
  await page.route(`**${API}/meetups`, (r) => r.fulfill({ json: { ok: true, meetups } }));
  let asked = 0;
  await page.route('**/api/membership/admin/fees', async (r) => {
    const answer = await gate(++asked);
    return answer ? r.fulfill({ json: answer }) : r.fulfill({ status: 500, json: { ok: false, error: 'Could not load the fee settings.' } });
  });
  await page.route(`**${API}/${ID}/bundle`, (r) => {
    sent.push(r.request().postDataJSON());
    return r.fulfill({ json: { ok: true, sponsor: saved } });
  });
  await page.goto(`/admin/sponsors?id=${ID}`);
  await page.getByRole('button', { name: 'Meetups and price' }).click();
  return { form: page.getByRole('region', { name: 'Meetups and price' }), sent };
}
const sponsorPays = { name: 'The sponsor pays it' };

test('fee settings that did not load keep the saved payer and block saving until they are read again', async ({ page }) => {
  // The page reads them once, the form once: both fail, then "Try again" works.
  let works = false;
  const { form, sent } = await openForm(page, () => (works ? OPEN : null));
  await expect(form.getByRole('radio', sponsorPays)).toBeChecked();
  await expect(form.getByRole('alert')).toContainText('The fee settings did not load');
  await form.getByRole('button', SAVE).click();
  await expect(form).toContainText('The fee settings did not load. Try again.');
  expect(sent).toEqual([]);
  expect(await axe(page)).toEqual([]);
  works = true;
  await form.getByRole('button', { name: 'Try again' }).click();
  await expect(form).toContainText('The sponsor pays CHF 724');
  await form.getByRole('button', SAVE).click();
  await expect.poll(() => sent).toEqual([{ eventIds: ['dec'], feePayer: 'sponsor', netPerMeetup: 700, pricePerMeetup: 724 }]);
});

test('fee settings that are still loading keep the saved payer and block saving', async ({ page }) => {
  let answer = (_: unknown) => {};
  const pendingRead = new Promise((done) => (answer = done));
  const { form, sent } = await openForm(page, () => pendingRead);
  await expect(form.getByRole('radio', sponsorPays)).toBeChecked();
  await form.getByRole('button', SAVE).click();
  await expect(form).toContainText('The fee settings are still loading.');
  expect(sent).toEqual([]);
  answer(OPEN);
  await expect(form).toContainText('The sponsor pays CHF 724');
});

test('a fee policy that was withdrawn does not make ZurichJS absorb a saved fee by itself', async ({ page }) => {
  const { form, sent } = await openForm(page, () => ({ ok: true, gate: { open: false, reason: 'Passing the fee on is not approved.' } }));
  await expect(form.getByRole('radio', sponsorPays)).toBeChecked();
  await expect(form).toContainText('Passing the fee on is not approved.');
  await form.getByRole('button', SAVE).click();
  await expect(form).toContainText('To save, choose “ZurichJS absorbs it”.');
  expect(sent).toEqual([]);
  await form.getByRole('radio', { name: 'ZurichJS absorbs it' }).check();
  await form.getByRole('button', SAVE).click();
  await expect.poll(() => sent).toEqual([{ eventIds: ['dec'], feePayer: 'absorb', pricePerMeetup: 700 }]);
});

test('an older server gets the price the sponsor pays, and the form says what it saved', async ({ page }) => {
  // It knows pricePerMeetup only, and answers without the fee.
  const old = pending({ pricePerMeetup: 724, netPerMeetup: null });
  const { form, sent } = await openForm(page, () => OPEN, old);
  await form.getByLabel('Amount per meetup (CHF)').fill('700');
  await form.getByRole('radio', sponsorPays).check();
  await expect(form).toContainText('The sponsor pays CHF 724');
  await form.getByRole('button', SAVE).click();
  await expect(page.getByText('Saved: CHF 724 for one meetup.', { exact: true })).toBeVisible();
  expect(sent).toMatchObject([{ pricePerMeetup: 724 }]);
});

test('a sponsorship the sponsor started has no choice, and says why', async ({ page }) => {
  const { form, sent } = await openForm(page, () => OPEN, pending({ pricePerMeetup: 600, netPerMeetup: null }, { source: 'self_serve' }));
  await expect(form).toContainText('They started this sponsorship themselves');
  await expect(form.getByRole('radio')).toHaveCount(0);
  await form.getByRole('button', SAVE).click();
  await expect.poll(() => sent).toEqual([{ eventIds: ['dec'], feePayer: 'absorb', pricePerMeetup: 600 }]);
});

test('a total above one payment is refused at the amount', async ({ page }) => {
  const many = Array.from({ length: 11 }, (_, i) => ({ id: `m${i}`, title: `Meetup ${i}`, date: '2027-02-10' }));
  const { form, sent } = await openForm(page, () => OPEN, undefined, many);
  for (const m of many) await form.getByRole('checkbox', { name: new RegExp(`^${m.title},`) }).check();
  await form.getByLabel('Amount per meetup (CHF)').fill('95000');
  await form.getByRole('button', SAVE).click();
  await expect(form.getByLabel('Amount per meetup (CHF)')).toHaveAccessibleDescription(/above CHF 1’000’000/);
  expect(sent).toEqual([]);
});

test('a payment link does not offer to add the fee again', async ({ page }) => {
  await admin(page, () => pending({ pricePerMeetup: 724, netPerMeetup: 700 }));
  const choices: (string | null)[] = [];
  await page.route(`**${API}/${ID}/payment-link**`, (r) => {
    choices.push(new URL(r.request().url()).searchParams.get('feeChoice'));
    return r.fulfill({
      json: {
        ok: true,
        preview: {
          purpose: 'Sponsorship of one meetup',
          feeChoice: 'absorb',
          feeChoiceLabel: 'ZurichJS covers the fees',
          base: 'CHF 724.00',
          surcharge: null,
          total: 'CHF 724.00',
          totalMinor: 72_400,
          tariffVersion: null,
          policyVersion: null,
          estimate: { tariffVersion: 'stripe-ch-international-2026-11', fee: 'CHF 23.83', net: 'CHF 700.17' },
        },
      },
    });
  });
  await page.goto(`/admin/sponsors?id=${ID}`);
  await page.getByRole('button', { name: 'Create payment link' }).click();
  const form = page.getByRole('region', { name: 'Create payment link' });
  await expect(form).toContainText('CHF 724 for one meetup (CHF 700 + CHF 24 payment processing fee)');
  await expect(form).toContainText('The price covers Stripe’s fee, so it is not added again.');
  await expect(form).toContainText('CHF 700.17');
  await expect(form.getByRole('radio')).toHaveCount(0);
  expect(choices).toEqual(['absorb']);
});

test('the invitation: one-time and paid online only, with the price the board saw', async ({ page }) => {
  const sent: Record<string, unknown>[] = [];
  await admin(page, () => pending({ pricePerMeetup: 724, netPerMeetup: 700 }));
  await page.route(`**${API}`, (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    sent.push(r.request().postDataJSON());
    return r.fulfill({ json: { ok: true, sponsor: pending({ pricePerMeetup: 724, netPerMeetup: 700, meetups: ['dec', 'jan'] }), emailed: 1 } });
  });
  await page.goto('/admin/sponsors?add=invite');
  await page.getByLabel('Company').fill('Acme AG');
  await page.getByLabel('Contact name').fill('Ana Muster');
  await page.getByLabel('Contact email').fill('ana@example.com');
  await page.getByRole('radio', { name: 'Community Builder' }).check();
  await page.getByRole('radio', { name: /^Yearly/ }).check();
  await expect(page.getByRole('radio', { name: 'The sponsor pays it' })).toHaveCount(0);
  await page.getByRole('radio', { name: 'Once, for chosen meetups' }).check();
  await page.getByRole('checkbox', { name: /December meetup/ }).check();
  await page.getByRole('checkbox', { name: /January meetup/ }).check();
  await page.getByLabel('Amount per meetup (CHF)').fill('700');
  await page.getByRole('radio', { name: 'The sponsor pays it' }).check();
  await expect(page.getByText('You receive CHF 700 per meetup.')).toContainText('The sponsor pays CHF 724 (CHF 24 covers Stripe’s fee). Total for 2 meetups: CHF 1’448.');
  await expect(page.getByText('What happens next').locator('xpath=following-sibling::p')).toContainText(
    'pays CHF 1’448 for 2 meetups (CHF 724 each: CHF 700 + CHF 24 payment processing fee) by card',
  );
  // A bank transfer has no card fee.
  await page.getByRole('radio', { name: 'They already paid us' }).check();
  await expect(page.getByLabel('Price per meetup (CHF)')).toHaveValue('700');
  await expect(page.getByRole('radio', { name: 'The sponsor pays it' })).toHaveCount(0);
  await page.getByRole('radio', { name: 'They will pay online' }).check();
  await page.getByRole('button', { name: 'Send invitation to Ana' }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ mode: 'invite', cycle: 'once', eventIds: ['dec', 'jan'], feePayer: 'sponsor', netPerMeetup: 700, pricePerMeetup: 724 });
});

const contact = { id: 'c-1', name: 'Ana Muster', email: 'ana@example.com', role: 'primary', hasAccount: true, pending: false, addedBy: 'board' };
const account = (s: unknown, over: Record<string, unknown> = {}) => ({
  ok: true,
  email: contact.email,
  agreementVersion: AGREEMENT.version,
  contact,
  sponsor: s,
  contacts: [contact],
  agreements: [],
  logos: [],
  contracts: [],
  pendingChange: null,
  signedCurrent: false,
  signer: null,
  invitation: null,
  ...over,
});

test('the sponsor reads the price, the fee and the total where they pay and in the plan', async ({ page }) => {
  await page.route('**/api/sponsorship/me', (r) =>
    r.fulfill({ json: account(pending({ pricePerMeetup: 724, netPerMeetup: 700, meetups: ['dec', 'jan'] }, { hasContract: false })) }),
  );
  await page.goto('/partners/account');
  await expect(page.getByRole('group', { name: /Pay$/ })).toContainText(
    'Price CHF 1’400. Payment processing fee CHF 48. Total CHF 1’448. The total covers our payment provider’s fee.',
  );
  await expect(page.getByRole('region', { name: 'Overview' })).toContainText('CHF 1’448 for 2 meetups (CHF 724 each: CHF 700 + CHF 24 payment processing fee)');
  await expect(page.getByText('ZurichJS covers')).toHaveCount(0);
  expect(await axe(page)).toEqual([]);
});

test('an offer with a payment link says the same, and not that ZurichJS covers the fee', async ({ page }) => {
  const quote = {
    id: 'q',
    purpose: 'Sponsorship of one meetup',
    plan: null,
    interval: null,
    per: null,
    feeChoice: 'absorb',
    base: 'CHF 724.00',
    surcharge: null,
    total: 'CHF 724.00',
  };
  const offer = { quote, payUrl: 'https://pay.example/1', preparing: false };
  await page.route('**/api/sponsorship/me', (r) => r.fulfill({ json: account(pending({ pricePerMeetup: 724, netPerMeetup: 700 }), { offer }) }));
  await page.goto('/partners/account');
  const region = page.getByRole('region', { name: 'Your offer' });
  for (const [term, value] of [
    ['Price', 'CHF 700.00'],
    ['Payment processing fee', 'CHF 24.00'],
    ['Total', 'CHF 724.00'],
  ] as const)
    await expect(region.getByText(term, { exact: true }).locator('..')).toContainText(value);
  await expect(region).toContainText('The total covers our payment provider’s fee.');
  await expect(region).not.toContainText('ZurichJS covers');
});
