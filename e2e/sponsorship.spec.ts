import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import { SPONSOR_POLICY } from '../apps/web/src/server/sponsor-policy.ts';
import { AGREEMENT } from '../packages/sponsorship/src/agreement.ts';
import { CYCLES, TIERS, feeLabel } from '../packages/sponsorship/src/tiers.ts';

/**
 * The signed-in sponsorship screens: /partners/account (SponsorAccount.tsx), the board's
 * /admin/sponsors (SponsorsAdmin.tsx) and the static /partners/agreement. The static server has
 * no API, so every /api call is answered here, in the shapes the routes' header comments give
 * (apps/web/src/pages/api/sponsorship, apps/web/src/pages/api/membership/admin/sponsors).
 */
const ACCOUNT = '/partners/account';
const ADMIN = '/admin/sponsors';
const ADMIN_API = '/api/membership/admin/sponsors';
const EMAIL = 'ana@acme.example';

/** A SponsorView (apps/web/src/server/sponsor.ts): Community Friend, yearly, by card, active. */
const sponsor = (over: Record<string, unknown> = {}) => ({
  id: '7d2f6a0e-5b1c-4f1e-9a53-2f0c8f1f0001',
  companyName: 'Acme AG',
  legalName: 'Acme Holding AG',
  billingAddress: 'Bahnhofstrasse 1\n8001 Zurich',
  vatId: null,
  website: 'https://acme.example',
  tier: 'friend',
  tierName: 'Community Friend',
  benefits: ['Logo on zurichjs.com'],
  cycle: 'yearly',
  cycleLabel: 'Yearly',
  feeLabel: feeLabel('friend', 'yearly'),
  pricePerMeetup: null,
  meetups: [],
  paymentMode: 'card',
  paymentLabel: 'By card',
  status: 'active',
  statusLabel: 'active',
  endedReason: null,
  startedAt: '2026-11-02',
  paidUntil: '2027-11-02',
  paidThrough: '2027-11-01',
  endsAt: null,
  lastDay: null,
  hasStripeCustomer: true,
  hasSubscription: true,
  hasContract: false,
  source: 'self_serve',
  ...over,
});

const contact = { id: 'c-1', name: 'Ana Muster', email: EMAIL, role: 'primary', hasAccount: true, pending: false, addedBy: null };

/** GET /api/sponsorship/me for a signed-in contact of a sponsor whose current agreement is signed. */
const me = (s: ReturnType<typeof sponsor> | null) => ({
  ok: true,
  email: EMAIL,
  agreementVersion: AGREEMENT.version,
  contact: s ? contact : null,
  sponsor: s,
  agreements: [],
  logos: [],
  contracts: [],
  pendingChange: null,
  signedCurrent: !!s,
  signer: s ? { name: 'Ana Muster', title: 'Head of Engineering' } : null,
  invitation: null,
});

function accountWithPlanOffer(offer: 'original' | 'revised' | null) {
  const current = sponsor({ cycle: 'quarterly', cycleLabel: 'Quarterly', feeLabel: 'CHF 840 a quarter' });
  return {
    ...me(current),
    fees: {
      inForce: { feeChoice: 'pass_through', surcharge: 'CHF 25.40', total: 'CHF 865.40', per: 'a quarter' },
      toConfirm: offer && {
        id: offer,
        feeChoice: 'pass_through',
        base: 'CHF 1’400.00',
        surcharge: 'CHF 42.13',
        total: 'CHF 1’442.13',
        per: 'a quarter',
        plan: { tier: 'builder', cycle: 'quarterly', timing: 'now', dueNow: offer === 'revised' ? 'CHF 123.46' : 'CHF 123.45', from: '2026-11-18T10:00:00Z', scheduled: false },
      },
    },
  };
}

/** The board's row and detail: the sponsor plus what only the board sees (adminSponsorView). */
const adminSponsor = (over: Record<string, unknown> = {}) => ({
  ...sponsor(),
  stripeCustomerId: null,
  stripeSubscriptionId: null,
  paymentLinkUrl: null,
  partnerId: null,
  rafflesEnabled: false,
  notes: null,
  endRequestedAt: null,
  createdAt: '2026-11-02T09:00:00.000Z',
  ...over,
});

const ACME = adminSponsor({ attention: [] });
const BOLT = adminSponsor({
  id: '7d2f6a0e-5b1c-4f1e-9a53-2f0c8f1f0002',
  companyName: 'Bolt GmbH',
  legalName: null,
  tier: 'builder',
  tierName: 'Community Builder',
  cycle: 'quarterly',
  cycleLabel: 'Quarterly',
  feeLabel: feeLabel('builder', 'quarterly'),
  paymentMode: 'manual',
  paymentLabel: 'By bank transfer to ZurichJS',
  status: 'past_due',
  statusLabel: 'payment overdue',
  paidUntil: '2026-11-01',
  paidThrough: '2026-10-31',
  hasStripeCustomer: false,
  hasSubscription: false,
  source: 'imported',
  createdAt: '2026-08-01T09:00:00.000Z',
  attention: ['manual_overdue'],
});

const axe = async (page: Page) => {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

/** Answers GET /api/sponsorship/me with whatever `current()` returns at that moment. */
const mockMe = (page: Page, current: () => unknown) => page.route('**/api/sponsorship/me', (route) => route.fulfill({ json: current() }));

/** The admin area signed in, with the list (recording each list request's query) and Bolt's detail. */
async function mockAdmin(page: Page) {
  const listQueries: string[] = [];
  await page.route('**/api/membership/admin/session', (route) => route.fulfill({ json: { ok: true, signedIn: true } }));
  await page.route(/\/api\/membership\/admin\/sponsors(\?.*)?$/, async (route: Route) => {
    const url = new URL(route.request().url());
    listQueries.push(url.search);
    const status = url.searchParams.get('status');
    const sponsors = [ACME, BOLT].filter((s) => !status || s.status === status);
    await route.fulfill({
      json: {
        ok: true,
        sponsors,
        counts: { pending: 0, active: 1, past_due: 1, ending: 0, ended: 0 },
        attentionLabels: { manual_overdue: 'Bank transfer overdue' },
      },
    });
  });
  await page.route(`**${ADMIN_API}/${BOLT.id}`, (route) => {
    const { attention, ...row } = BOLT;
    return route.fulfill({
      json: {
        ok: true,
        sponsor: row,
        attention,
        contacts: [{ id: 'c-9', name: 'Beat Beispiel', email: 'beat@bolt.example', role: 'billing', hasAccount: true, pending: false, addedBy: null }],
        agreements: [],
        logos: [],
        contracts: [],
        events: [],
        pendingChange: null,
      },
    });
  });
  return listQueries;
}

/** The list is cards on a phone and a table from the breakpoint; both are named "Sponsors". */
const sponsorList = (page: Page, isMobile: boolean) => (isMobile ? page.getByRole('list', { name: 'Sponsors' }) : page.getByRole('table', { name: 'Sponsors' }));

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-19T12:00:00+01:00'));
});

test.describe('the sponsorship page (/partners/account)', () => {
  test('a slow answer says so, and a failed one offers Try again instead of a signed-out or empty page', async ({ page }) => {
    await page.clock.install();
    let answered = false;
    await page.route('**/api/sponsorship/me', (route) => (answered ? route.abort('connectionrefused') : undefined));
    await page.goto(ACCOUNT);
    await expect(page.getByRole('status')).toHaveText('Loading your sponsorship…');
    // The clock also holds the frame that runs the island's effects: one step to schedule, one to pass 10 s.
    await page.clock.runFor(1_000);
    await page.clock.fastForward(11_000);
    await expect(page.getByRole('status')).toHaveText('Loading your sponsorship… This is taking longer than usual.');
    answered = true;
    await page.reload();
    await expect(page.getByRole('alert')).toContainText('We couldn’t reach the site.');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(page.getByLabel('Email')).toHaveCount(0);
  });

  test('a request that never answers ends with Try again after 20 seconds', async ({ page }) => {
    await page.clock.install();
    await page.route('**/api/sponsorship/me', () => undefined);
    await page.goto(ACCOUNT);
    await expect(page.getByRole('status')).toHaveText('Loading your sponsorship…');
    await page.clock.runFor(1_000);
    await page.clock.fastForward(20_000);
    await expect(page.getByRole('alert')).toContainText('We couldn’t reach the site.');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  });

  test('a platform 503 page offers Try again; only the site’s own 503 says accounts are not available', async ({ page }) => {
    let html = true;
    await page.route('**/api/sponsorship/me', (route) =>
      html
        ? route.fulfill({ status: 503, contentType: 'text/html', body: '<html>Service Unavailable</html>' })
        : route.fulfill({ status: 503, json: { ok: false, error: 'Sponsorship pages are not available yet.' } }),
    );
    await page.goto(ACCOUNT);
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(page.getByText(/not available yet/)).toHaveCount(0);
    html = false;
    await page.reload();
    await expect(page.getByText(/Sponsor accounts are not available yet/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
  });

  test('signed out: an invalid email is caught, a valid one asks for a sign-in link and says to check the inbox', async ({ page }) => {
    const sent: Record<string, unknown>[] = [];
    await page.route('**/api/sponsorship/me', (route) => route.fulfill({ status: 401, json: { ok: false, error: 'Sign in first.' } }));
    await page.route('**/api/auth/sign-in/magic-link', async (route) => {
      sent.push(route.request().postDataJSON());
      await route.fulfill({ json: { status: true } });
    });
    await page.goto(ACCOUNT);
    await expect(page.getByRole('heading', { name: 'Sign in to see your sponsorship' })).toBeVisible();
    const email = page.getByLabel('Work email');
    const submit = page.getByRole('button', { name: 'Email me a sign-in link' });

    await email.fill('not-an-email');
    await submit.click();
    await expect(page.getByText('Enter an email like name@example.com.')).toBeVisible();
    expect(sent).toEqual([]);

    await email.fill('  Ana@Acme.Example ');
    await submit.click();
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    await expect(page.getByText(`We sent a sign-in link to ${EMAIL}. It works once, for 15 minutes.`)).toBeVisible();
    expect(sent).toEqual([{ email: EMAIL, callbackURL: ACCOUNT, errorCallbackURL: `${ACCOUNT}?link=invalid` }]);
  });

  test('announces the empty coverage result in the loading status', async ({ page }) => {
    await mockMe(page, () => me(sponsor()));
    let release!: () => void;
    const pending = new Promise<void>((done) => {
      release = done;
    });
    await page.route('**/api/sponsorship/coverage', async (route) => {
      await pending;
      await route.fulfill({ json: { ok: true, checked: true, meetups: [] } });
    });
    await page.goto(ACCOUNT);
    const status = page.getByRole('region', { name: 'Meetups', exact: true }).getByRole('status');
    await expect(status).toHaveText('Loading your meetups…');
    const original = await status.elementHandle();
    release();
    await expect(status).toContainText('No meetups are confirmed');
    expect(await original!.evaluate((node) => node.isConnected && node.textContent?.includes('No meetups are confirmed'))).toBe(true);
  });

  test('signed in: covered meetups load on their own, say their state in words, and retry after an error', async ({ page }) => {
    let calls = 0;
    await mockMe(page, () => me(sponsor()));
    await page.route('**/api/sponsorship/coverage', (route) =>
      ++calls === 1
        ? route.fulfill({ status: 502, json: { ok: false, error: 'We couldn’t load your meetups right now.' } })
        : route.fulfill({
            json: {
              ok: true,
              checked: true,
              meetups: [
                { eventId: 'e-dec', title: 'ZurichJS Meetup December', date: '2026-12-09', state: 'cancelled', url: '/events/zurichjs-december' },
                { eventId: 'e-jan', title: 'ZurichJS Meetup January', date: '2027-01-13', state: 'upcoming', url: '/events/zurichjs-january' },
              ],
            },
          }),
    );
    await page.goto(ACCOUNT);
    const section = page.getByRole('region', { name: 'Meetups', exact: true });
    await expect(section.getByText('We couldn’t load your meetups right now.')).toBeVisible();
    // The rest of the account still shows.
    await expect(page.getByText(`Signed in as ${EMAIL}`)).toBeVisible();
    await section.getByRole('button', { name: 'Try again' }).click();
    await expect(section.getByRole('heading', { name: 'ZurichJS Meetup January' })).toBeVisible();
    await expect(section.getByText('Cancelled')).toBeVisible();
    await expect(section.getByText('Upcoming')).toBeVisible();
    await expect(section.getByRole('link', { name: 'View event ZurichJS Meetup January' })).toHaveAttribute('href', '/events/zurichjs-january');
    expect(await axe(page)).toEqual([]);
  });

  test('signed in: the covered meetups still show when the sponsorship itself fails to load', async ({ page }) => {
    await page.route('**/api/sponsorship/me', (route) => route.fulfill({ status: 502, json: { ok: false, error: 'We couldn’t load your billing right now.' } }));
    await page.route('**/api/sponsorship/coverage', (route) =>
      route.fulfill({
        json: {
          ok: true,
          once: false,
          checked: true,
          meetups: [{ eventId: 'e-jan', title: 'ZurichJS Meetup January', date: '2027-01-13', state: 'upcoming', url: '/events/zurichjs-january' }],
        },
      }),
    );
    await page.goto(ACCOUNT);
    await expect(page.getByText('We couldn’t load your billing right now.')).toBeVisible();
    const section = page.getByRole('region', { name: 'Meetups you sponsor' });
    await expect(section.getByRole('link', { name: 'View event ZurichJS Meetup January' })).toBeVisible();
    expect(await axe(page)).toEqual([]);
  });

  test('without accounts configured (503) the page says so and offers no form', async ({ page }) => {
    await page.route('**/api/sponsorship/me', (route) => route.fulfill({ status: 503, json: { ok: false } }));
    await page.goto(ACCOUNT);
    await expect(page.getByText('Sponsor accounts are not available yet.')).toBeVisible();
    await expect(page.getByRole('main').getByRole('textbox')).toHaveCount(0);
  });

  test('signed in without a sponsorship: tiers show the fee of the chosen billing, and signing posts the plan to /start', async ({ page }) => {
    const sent: Record<string, unknown>[] = [];
    await mockMe(page, () => me(null));
    await page.route('**/api/sponsorship/start', async (route) => {
      sent.push(route.request().postDataJSON());
      await route.fulfill({ json: { ok: true, checkoutUrl: `${ACCOUNT}?checkout=cancelled` } });
    });
    await page.goto(ACCOUNT);
    await expect(page.getByRole('heading', { name: 'Start a sponsorship' })).toBeVisible();
    await expect(page.getByText(`Signed in as ${EMAIL}`)).toBeVisible();

    // Yearly and Community Friend are the defaults; every tier is offered with its yearly fee.
    const tiers = page.getByRole('group', { name: 'Tier' });
    const billing = page.getByRole('group', { name: 'How often you pay' });
    await expect(billing.getByRole('radio', { name: 'Yearly' })).toBeChecked();
    await expect(tiers.getByRole('radio', { name: `Community Friend, ${feeLabel('friend', 'yearly')}` })).toBeChecked();
    for (const t of TIERS) await expect(tiers.getByRole('radio', { name: `${t.name}, ${feeLabel(t.key, 'yearly')}` })).toBeVisible();
    await expect(billing.getByRole('radio')).toHaveCount(CYCLES.length);

    // Another billing shows that billing's fees.
    await billing.getByRole('radio', { name: 'Quarterly' }).check();
    for (const t of TIERS) await expect(tiers.getByRole('radio', { name: `${t.name}, ${feeLabel(t.key, 'quarterly')}` })).toBeVisible();
    await expect(tiers.getByRole('radio', { name: 'Community Builder, CHF 1’400 a quarter' })).toBeVisible();
    await tiers.getByRole('radio', { name: /^Community Builder,/ }).check();

    // Nothing is sent until the company is named and the agreement is signed in full.
    const submit = page.getByRole('button', { name: 'Sign and continue' });
    await submit.click();
    await expect(page.getByText('Add the company name.')).toBeVisible();
    await expect(page.getByText('Accept the sponsorship agreement to continue.')).toBeVisible();
    await expect(page.getByText('Add your full name to sign.')).toBeVisible();
    expect(sent).toEqual([]);

    await page.getByLabel('Company name').fill('Acme AG');
    await page.getByRole('checkbox', { name: 'I have read and accept the sponsorship agreement on behalf of Acme AG.' }).check();
    await page.getByLabel('Your full name').fill('Ana Muster');
    await page.getByLabel('Your role at the company').fill('Head of Engineering');
    await submit.click();

    // The (stubbed) Stripe page sends them back without paying.
    const failed = page.getByRole('region', { name: 'Your payment did not go through' });
    await expect(failed.getByRole('alert')).toContainText('Nothing was charged.');
    expect(sent).toEqual([
      {
        companyName: 'Acme AG',
        legalName: '',
        website: '',
        billingAddress: '',
        vatId: '',
        tier: 'builder',
        cycle: 'quarterly',
        signerName: 'Ana Muster',
        signerTitle: 'Head of Engineering',
        agreementVersion: AGREEMENT.version,
      },
    ]);
  });

  test('an active sponsorship: the summary, then ending it; a failed request (500) is explained and keeps the form', async ({ page }) => {
    let current = sponsor();
    const sent: unknown[] = [];
    let fail = true;
    await mockMe(page, () => me(current));
    await page.route('**/api/sponsorship/end', async (route) => {
      sent.push(route.request().postDataJSON());
      if (fail) return route.fulfill({ status: 500, body: 'Internal Server Error' });
      current = sponsor({ status: 'ending', statusLabel: 'ending', endsAt: '2027-11-02', lastDay: '2027-11-01' });
      await route.fulfill({ json: { ok: true, sponsor: current } });
    });
    await page.goto(ACCOUNT);

    const card = page.getByRole('region', { name: 'Overview' });
    const active = page.getByRole('region', { name: 'Your sponsorship is active' });
    await expect(active.getByText('Paid through 1st November 2027.')).toBeVisible();
    const row = (term: string, group = card) => group.locator('dl > div', { has: page.locator('dt', { hasText: new RegExp(`^${term}$`) }) }).locator('dd');
    await expect(row('Company')).toHaveText('Acme AG');
    await expect(row('Plan')).toHaveText('Community Friend');
    await expect(row('Price')).toHaveText('CHF 3’000 a year');
    await expect(row('How often you pay')).toHaveText('Yearly');
    const payments = page.getByRole('region', { name: 'Payments' });
    await expect(row('How you pay', payments)).toHaveText('By card');
    await expect(row('Paid through', payments)).toHaveText('1st November 2027');
    await expect(card.getByRole('button', { name: 'Change your plan' })).toBeVisible();

    const end = page.getByRole('region', { name: 'End sponsorship' });
    await end.getByRole('button', { name: 'End sponsorship' }).click();
    await expect(end.getByText(/your last day is 1st November 2027/)).toBeVisible();
    // The current agreement is signed, so ending is one tick: without it nothing is sent.
    const tick = end.getByRole('checkbox', { name: /^Confirm as Ana Muster, Head of Engineering/ });
    const confirm = end.getByRole('button', { name: 'End the sponsorship' });
    await confirm.click();
    await expect(end.getByText('Tick the box to confirm.')).toBeVisible();
    expect(sent).toEqual([]);

    await tick.check();
    await confirm.click();
    await expect(end.getByRole('alert')).toHaveText('The site did not confirm this, so we don’t know whether it was saved. Reload the page to check before you try again.');
    // Nothing is lost: the form is still open and ticked, and the sponsorship still shows as active.
    await expect(tick).toBeChecked();
    await expect(confirm).toBeEnabled();
    await expect(active.getByText('Paid through 1st November 2027.')).toBeVisible();

    await page.reload();
    await expect(active.getByText('Paid through 1st November 2027.')).toBeVisible();
    await end.getByRole('button', { name: 'End sponsorship' }).click();
    await tick.check();
    fail = false;
    await confirm.click();
    await expect(end.getByRole('status')).toHaveText('Done. Your sponsorship ends after 1st November 2027. Nothing more is charged, and you can keep it until then.');
    await expect(end.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Your sponsorship ends on 1st November 2027' }).getByRole('button', { name: 'Keep the sponsorship' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Change your plan' })).toHaveCount(0);
    const signed = { confirm: true, agreementVersion: AGREEMENT.version };
    expect(sent).toEqual([signed, signed]);
  });

  test('when Stripe could not be asked for a scheduled change, the page says so instead of showing none', async ({ page }) => {
    await mockMe(page, () => ({ ...me(sponsor()), pendingChangeUnknown: true }));
    await page.goto(ACCOUNT);
    await expect(page.getByText('We couldn’t check for a change waiting for your renewal. Reload the page to see it.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Keep current plan' })).toHaveCount(0);
  });

  test('while the scheduled change is unknown, a change from the renewal waits for Check again', async ({ page }) => {
    let unknown = true;
    let plans = 0;
    await mockMe(page, () => ({ ...me(sponsor()), pendingChangeUnknown: unknown }));
    await page.route('**/api/sponsorship/plan', (route) => {
      plans++;
      return route.fulfill({ json: { ok: true } });
    });
    await page.goto(ACCOUNT);
    const card = page.getByRole('region', { name: 'Overview' });
    await card.getByRole('button', { name: 'Change your plan' }).click();
    const form = page.locator('#panel-change');
    await form.getByRole('radio', { name: 'Monthly' }).check();
    await expect(form.getByText(/We couldn’t check whether you already have a change scheduled/)).toBeVisible();
    await expect(form.getByRole('button', { name: /Sign and change|Confirm the change/ })).toHaveCount(0);
    unknown = false;
    await form.getByRole('button', { name: 'Check again' }).click();
    await expect(form.getByRole('button', { name: /Sign and change|Confirm the change/ })).toBeVisible();
    expect(plans).toBe(0);
  });

  test('a revised invoice requires fresh consent to its price before submitting the upgrade', async ({ page }) => {
    let revised = false;
    const attempts: unknown[] = [];
    await mockMe(page, () => accountWithPlanOffer(revised ? 'revised' : 'original'));
    await page.route('**/api/sponsorship/plan', (route) => {
      attempts.push(route.request().postDataJSON());
      if (attempts.length === 3) return route.fulfill({ json: { ok: true, timing: 'now', from: null } });
      const first = !revised;
      revised = true;
      return route.fulfill({
        status: first ? 409 : 502,
        json: { ok: false, error: first ? 'This offer was replaced. Review the current quote.' : 'The payment was not confirmed.' },
      });
    });
    await page.goto(ACCOUNT);
    const panel = page.getByRole('region', { name: 'Change tier or how often you pay' });
    const value = (term: string) =>
      panel
        .locator('dl > div')
        .filter({ has: page.getByText(term, { exact: true }) })
        .locator('dd');
    const submit = panel.getByRole('button', { name: 'Confirm the change' });
    await expect(panel.getByText('Your current plan is Community Friend, CHF 865.40 a quarter.')).toBeVisible();
    await expect(value('Plan')).toHaveText('Community Builder');
    await expect(value('Processing fee')).toHaveText('CHF 42.13');
    await expect(value('Recurring total')).toHaveText('CHF 1’442.13 a quarter');
    await expect(value('Due today')).toHaveText('CHF 123.45');
    await expect(value('Effective date')).toHaveText('When the upgrade is confirmed');
    await expect(panel.getByText(/Proration calculated as of 18th Nov 2026, 11:00/)).toBeVisible();

    const confirm = async () => {
      for (const tick of await panel.getByRole('checkbox').all()) await tick.press('Space');
      await submit.press('Enter');
    };
    await confirm();
    await expect(panel.getByRole('alert')).toHaveText('This offer was replaced. Review the current quote.');
    await panel.getByRole('button', { name: 'Check latest offer' }).press('Enter');
    await expect(panel.getByRole('heading', { level: 2 })).toBeFocused();
    await expect(value('Due today')).toHaveText('CHF 123.46');
    await expect(submit).toBeDisabled();
    await confirm();
    await expect(panel.getByRole('alert')).toHaveText('The payment was not confirmed.');
    await expect(panel.getByRole('status')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Overview' })).toContainText('Community Friend');
    for (const tick of await panel.getByRole('checkbox').all()) await tick.check();
    await submit.press('Enter');
    await expect(page.getByText(/Your sponsorship is now Community Builder, CHF 1’442.13 a quarter/)).toBeVisible();
    expect(attempts).toEqual(['original', 'revised', 'revised'].map((quoteId) => expect.objectContaining({ quoteId, acceptFee: true, confirm: true })));
  });

  test('an expired offer closes its confirmation and leaves the sponsor with the next step', async ({ page }) => {
    let expired = false;
    await mockMe(page, () => accountWithPlanOffer(expired ? null : 'original'));
    await page.route('**/api/sponsorship/plan', (route) => {
      expired = true;
      return route.fulfill({ status: 409, json: { ok: false, field: 'quoteId', error: 'This offer expired. Ask the board for a new one.' } });
    });
    await page.goto(ACCOUNT + '?change=builder-quarterly');
    const panel = page.getByRole('region', { name: 'Change tier or how often you pay' });
    await expect(panel.getByRole('checkbox')).toHaveCount(2);
    for (const tick of await panel.getByRole('checkbox').all()) await tick.check();
    await panel.getByRole('button', { name: 'Confirm the change' }).click();
    const notice = page.getByRole('alert').filter({ hasText: 'This offer expired. Ask the board for a new one.' });
    await expect(notice).toBeFocused();
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Overview' })).toContainText('Community Friend');
    await expect(page).toHaveURL(new RegExp(ACCOUNT + '$'));
  });

  test('a raffle offer links the raffle terms the sponsor accepts', async ({ page }) => {
    await mockMe(page, () => ({ ...me(sponsor()), rafflesShown: true }));
    const terms = { open: true, ...SPONSOR_POLICY.raffleTerms };
    await page.route('**/api/sponsorship/raffles', (route) =>
      route.fulfill({
        json: {
          ok: true,
          eligible: true,
          reason: null,
          terms,
          raffles: [
            {
              id: 'r-1',
              eventId: 'e-dec',
              eventDate: '2026-12-09',
              next: 'accept',
              concluded: false,
              eventTitle: 'ZurichJS Meetup December',
              eventDateLabel: '9th December 2026',
              prize: 'Mechanical keyboard',
              quantity: 1,
              fulfilment: 'zurichjs',
              stage: 'offered',
              stageLabel: 'Offered, waiting for you',
              funding: 'unpaid',
              termsVersion: terms.version,
              accepted: false,
              quote: { id: 'q-1', base: 'CHF 500.00', surcharge: null, total: 'CHF 500.00' },
              payUrl: null,
              reason: null,
              entries: null,
              shares: [],
              deletionTasks: [],
            },
          ],
        },
      }),
    );
    await page.goto(ACCOUNT);
    const offer = page
      .getByRole('listitem')
      .filter({ has: page.locator('#raffle-r-1') })
      .last();
    await expect(offer.getByRole('link', { name: 'raffle terms' })).toHaveAttribute('href', terms.url);
    await expect(offer.getByText('(version 2026-12-01)')).toBeVisible();
    await expect(offer.getByRole('button', { name: 'Accept the offer' })).toBeDisabled();
    expect(await axe(page)).toEqual([]);
    // The button in the offer email.
    await page.goto(`${ACCOUNT}?raffle=r-1`);
    await expect(page.locator('#raffle-r-1')).toBeFocused();
    await expect(offer).toBeInViewport();
  });

  test('retrying the raffle meetup list preserves the proposal', async ({ page }) => {
    let reads = 0;
    await mockMe(page, () => ({ ...me(sponsor()), rafflesShown: true }));
    await page.route('**/api/sponsorship/raffles', (route) => route.fulfill({ json: { ok: true, eligible: true, raffles: [], terms: { open: true } } }));
    await page.route('**/api/sponsorship/meetups', (route) =>
      ++reads === 1
        ? route.fulfill({ status: 503, json: { ok: false, error: 'The meetup list is unavailable.' } })
        : route.fulfill({ json: { ok: true, meetups: [{ id: 'upcoming', title: 'Mock meetup', date: '2026-12-12' }] } }),
    );
    await page.goto(ACCOUNT);
    const panel = page.getByRole('region', { name: 'Meetups and raffles' });
    await panel.getByRole('button', { name: 'Propose a raffle' }).click();
    await panel.getByLabel('Prize', { exact: true }).fill('Keyboard');
    await expect(panel.getByRole('button', { name: 'Send the proposal' })).toBeDisabled();
    await panel.getByRole('button', { name: 'Try again' }).press('Enter');
    await panel.getByLabel('Meetup', { exact: true }).selectOption('upcoming');
    await expect(panel.getByLabel('Prize', { exact: true })).toHaveValue('Keyboard');
    await expect(panel.getByRole('button', { name: 'Send the proposal' })).toBeEnabled();
    await expect(panel.getByText('The meetup list is unavailable.')).toHaveCount(0);
  });

  test('a change link opened while the scheduled change is unknown cannot be confirmed yet', async ({ page }) => {
    await mockMe(page, () => ({ ...me(sponsor()), pendingChangeUnknown: true }));
    await page.goto(`${ACCOUNT}?change=friend-monthly`);
    const linked = page.getByRole('region', { name: 'Change tier or how often you pay' });
    await expect(linked.getByText(/We couldn’t check whether you already have a change scheduled/)).toBeVisible();
    await expect(linked.getByRole('button', { name: /Sign and change|Confirm the change/ })).toHaveCount(0);
    await expect(linked.getByRole('button', { name: 'Check again' })).toBeVisible();
  });

  test('a linked immediate upgrade waits for a readable renewal and confirms the plan it replaces', async ({ page }) => {
    let unknown = true;
    const requests: unknown[] = [];
    await mockMe(page, () => ({ ...me(sponsor()), pendingChangeUnknown: unknown, pendingChange: unknown ? null : { tier: 'friend', cycle: 'monthly', from: '2027-11-02' } }));
    await page.route('**/api/sponsorship/plan', (route) => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true, timing: 'now', from: null } });
    });
    await page.goto(`${ACCOUNT}?change=builder-yearly`);
    const form = page.getByRole('region', { name: 'Change tier or how often you pay' });
    await expect(form.getByRole('button', { name: 'Check again' })).toBeVisible();
    await expect(form.getByRole('button', { name: 'Confirm the change' })).toHaveCount(0);
    unknown = false;
    await form.getByRole('button', { name: 'Check again' }).click();
    await expect(form.getByText(/replaces Community Friend.*month.*2nd November 2027/)).toBeVisible();
    expect(requests).toEqual([]);
    await form.getByRole('checkbox').check();
    await form.getByRole('button', { name: 'Confirm the change' }).click();
    expect(requests).toEqual([expect.objectContaining({ tier: 'builder', cycle: 'yearly', replaces: 'friend-monthly@2027-11-02' })]);
  });

  test('a sponsorship that is ending can be kept: /end/undo is called and the page says it continues', async ({ page }) => {
    let current = sponsor({ status: 'ending', statusLabel: 'ending', endsAt: '2027-11-02', lastDay: '2027-11-01' });
    let undone = 0;
    await mockMe(page, () => me(current));
    await page.route('**/api/sponsorship/end/undo', async (route) => {
      undone += 1;
      current = sponsor();
      await route.fulfill({ json: { ok: true, sponsor: current } });
    });
    await page.goto(ACCOUNT);
    const ending = page.getByRole('region', { name: 'Your sponsorship ends on 1st November 2027' });
    await expect(ending).toBeVisible();
    // Nothing to end twice.
    await expect(page.getByRole('heading', { name: 'End sponsorship' })).toHaveCount(0);

    await ending.getByRole('button', { name: 'Keep the sponsorship' }).click();
    const done = page.getByRole('status').filter({ hasText: 'Done. Your sponsorship continues as before, and it renews as usual.' });
    await expect(done).toBeFocused();
    await expect(page.getByRole('region', { name: 'Your sponsorship is active' })).toContainText('Paid through 1st November 2027');
    await expect(page.getByRole('button', { name: 'Keep the sponsorship' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'End sponsorship' })).toBeVisible();
    expect(undone).toBe(1);
  });

  test('the signed-in page has no axe violations', async ({ page }) => {
    await mockMe(page, () => me(sponsor()));
    await page.goto(ACCOUNT);
    await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
    expect(await axe(page)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ the status of a sponsorship */

const PENDING = { status: 'pending', statusLabel: 'waiting for payment', startedAt: null, paidUntil: null, paidThrough: null, hasStripeCustomer: false, hasSubscription: false };
const INVITED = { ...PENDING, source: 'invited', billingAddress: null };
const TRANSFER = { paymentMode: 'manual', paymentLabel: 'By bank transfer to ZurichJS', hasStripeCustomer: false, hasSubscription: false };
const BUNDLE = {
  ...INVITED,
  cycle: 'once',
  cycleLabel: 'One-time',
  hasContract: true,
  pricePerMeetup: 375,
  feeLabel: 'CHF 750 for 2 meetups (CHF 375 each)',
  meetups: [
    { eventId: 'a', title: 'December meetup', date: '2026-12-10' },
    { eventId: 'b', title: 'January meetup', date: '2027-01-13' },
  ],
};
const quote = (over: Record<string, unknown> = {}) => ({
  id: 'q',
  purpose: 'Community Friend for 2 meetups',
  plan: null,
  interval: null,
  per: null,
  feeChoice: 'pass_through',
  base: 'CHF 750.00',
  surcharge: 'CHF 22.65',
  total: 'CHF 772.65',
  ...over,
});
const yearly = quote({ interval: 'year', per: 'a year', base: 'CHF 3’000.00', surcharge: 'CHF 90.00', total: 'CHF 3’090.00' });
const LOGO = { id: 'l', filename: 'acme.svg', contentType: 'image/svg+xml', bytes: 90, uploadedBy: 'sponsor', uploadedAt: '2026-11-03T10:00:00Z' };
/** An account with its logo, so that nothing but the state under test asks for something. */
const withLogo = (s: Record<string, unknown> | null, over: Record<string, unknown> = {}) => ({ ...me(s && sponsor(s)), logos: s ? [LOGO] : [], ...over });

type Status = { state: string; data: unknown; search?: string; code?: number; tone: string; title: string; action?: string; role?: 'link' | 'button' };
const STATUSES: Status[] = [
  {
    state: 'checkout cancelled',
    data: withLogo(PENDING),
    search: '?checkout=cancelled',
    tone: 'danger',
    title: 'Your payment did not go through',
    action: 'Pay CHF 3’000 by card',
    role: 'link',
  },
  { state: 'card payment failed', data: withLogo({ status: 'past_due' }), tone: 'danger', title: 'Your payment failed', action: 'Update your card', role: 'button' },
  { state: 'bank transfer overdue', data: withLogo({ ...TRANSFER, status: 'past_due' }), tone: 'danger', title: 'Your payment is overdue', action: 'Email us', role: 'link' },
  {
    state: 'payment link ready',
    data: withLogo(BUNDLE, { offer: { quote: quote(), payUrl: 'https://pay.example/1', preparing: false } }),
    tone: 'action',
    title: 'Payment needed',
    action: 'Pay CHF 772.65 by card',
    role: 'link',
  },
  {
    state: 'payment link being prepared',
    data: withLogo(BUNDLE, { offer: { quote: quote(), payUrl: null, preparing: true } }),
    tone: 'waiting',
    title: 'We are preparing your payment link',
  },
  {
    state: 'invited, nothing signed',
    data: withLogo(INVITED, { signedCurrent: false, signer: null }),
    tone: 'action',
    title: 'Finish setting up: sign and pay',
    action: 'Go to sign and pay',
    role: 'link',
  },
  { state: 'invited, contract on file', data: withLogo({ ...INVITED, hasContract: true }), tone: 'action', title: 'Finish setting up: pay', action: 'Go to payment', role: 'link' },
  {
    state: 'a plan to confirm',
    data: withLogo({}),
    search: '?change=builder-yearly',
    tone: 'action',
    title: 'Please confirm your new plan',
    action: 'Review the new plan',
    role: 'link',
  },
  {
    state: 'the end to confirm',
    data: withLogo({}),
    search: '?change=end',
    tone: 'action',
    title: 'Please confirm the end of your sponsorship',
    action: 'Review the end',
    role: 'link',
  },
  {
    state: 'a fee to confirm',
    data: withLogo({}, { fees: { inForce: null, toConfirm: yearly } }),
    tone: 'action',
    title: 'Please confirm your new fee',
    action: 'Review the new fee',
    role: 'link',
  },
  {
    state: 'ending',
    data: withLogo({ status: 'ending', endsAt: '2027-11-02', lastDay: '2027-11-01' }),
    tone: 'action',
    title: 'Your sponsorship ends on 1st November 2027',
    action: 'Keep the sponsorship',
    role: 'button',
  },
  {
    state: 'adding a card cancelled',
    data: withLogo(TRANSFER),
    search: '?checkout=cancelled',
    tone: 'action',
    title: 'Your card was not added',
    action: 'Add a card',
    role: 'button',
  },
  {
    state: 'paid time ending, by transfer',
    data: withLogo({ ...TRANSFER, paidUntil: '2026-12-10', paidThrough: '2026-12-09' }),
    tone: 'action',
    title: 'Your paid time ends on 9th December 2026',
    action: 'Add a card',
    role: 'button',
  },
  {
    state: 'active, a change scheduled',
    data: withLogo({}, { pendingChange: { tier: 'builder', cycle: 'yearly', from: '2027-11-02' } }),
    tone: 'good',
    title: 'Your sponsorship is active',
  },
  { state: 'active, no logo', data: withLogo({}, { logos: [] }), tone: 'good', title: 'Your sponsorship is active', action: 'Add your logo', role: 'link' },
  { state: 'active', data: withLogo({}), tone: 'good', title: 'Your sponsorship is active' },
  { state: 'active, one-time', data: withLogo({ ...BUNDLE, status: 'active', hasStripeCustomer: true }), tone: 'good', title: 'Your sponsorship is active' },
  {
    state: 'ended',
    data: withLogo({ status: 'ended', endedReason: 'cancelled', lastDay: '2026-10-31' }),
    tone: 'neutral',
    title: 'Your sponsorship ended on 31st October 2026',
    action: 'Sponsor again',
    role: 'button',
  },
  {
    state: 'ended by ZurichJS',
    data: withLogo({ status: 'ended', endedReason: 'terminated' }),
    tone: 'neutral',
    title: 'Your sponsorship has ended',
    action: 'Email us',
    role: 'link',
  },
  {
    state: 'invited by a colleague',
    data: withLogo(null, { invitation: { company: 'Acme AG', tierName: 'Community Friend' } }),
    tone: 'action',
    title: 'Join Acme AG’s sponsorship',
    action: 'Join',
    role: 'button',
  },
  { state: 'no sponsorship yet', data: withLogo(null), tone: 'action', title: 'You have no sponsorship yet', action: 'Choose a plan', role: 'link' },
  { state: 'payment being confirmed', data: withLogo(PENDING), search: '?checkout=done', tone: 'waiting', title: 'Your payment is being confirmed' },
  { state: 'signed out', data: { ok: false }, code: 401, tone: 'neutral', title: 'Sign in to see your sponsorship' },
  { state: 'signed out, an expired link', data: { ok: false }, code: 401, search: '?link=invalid', tone: 'danger', title: 'That sign-in link no longer works' },
  { state: 'not loaded', data: { ok: false, error: 'Try later.' }, code: 502, tone: 'danger', title: 'Your sponsorship did not load', action: 'Try again', role: 'button' },
  { state: 'not available', data: { ok: false }, code: 503, tone: 'neutral', title: 'Not available yet' },
];

test.describe('the status on the sponsorship page', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/sponsorship/coverage', (r) => r.fulfill({ json: { ok: true, once: false, checked: true, meetups: [] } }));
    await page.route('**/api/sponsorship/meetups', (r) => r.fulfill({ json: { ok: true, meetups: [] } }));
    await page.route('**/api/sponsorship/logo/*', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>' }));
  });

  for (const { state, data, search = '', code = 200, tone, title, action, role } of STATUSES) {
    test(`${state}: “${title}” comes first, with one action, on the first screen`, async ({ page }) => {
      await page.route('**/api/sponsorship/me', (r) => r.fulfill({ status: code, json: data }));
      const status = page.locator('[data-status]');
      for (const viewport of [
        { width: 390, height: 844 },
        { width: 1280, height: 800 },
      ]) {
        await page.setViewportSize(viewport);
        await page.goto(ACCOUNT + search);
        await expect(status).toHaveAttribute('data-status', tone);
        await expect(status.getByRole('heading', { level: 2 })).toHaveText(title);
        // The whole status with its action, without scrolling, before anything else on the page.
        await expect(status).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(() => scrollY)).toBe(0);
        expect(await page.locator('#sponsor-account h2').first().textContent()).toBe(title);
        if (action && role) {
          await expect(status.getByRole(role, { name: action, exact: true })).toBeInViewport({ ratio: 1 });
          // Not offered twice.
          await expect(
            page
              .locator('main')
              .getByRole('button', { name: action, exact: true })
              .or(page.locator('main').getByRole('link', { name: action, exact: true })),
          ).toHaveCount(1);
        } else {
          await expect(status.locator('button')).toHaveCount(0);
        }
        // The yellow button is the one action of a status that waits for them.
        const yellow = await page
          .locator('main a, main button')
          .evaluateAll((all) => all.filter((e) => getComputedStyle(e).backgroundColor === 'rgb(241, 226, 113)').map((e) => e.textContent));
        expect(yellow).toEqual(tone === 'action' ? [action] : []);
      }
      expect(await axe(page)).toEqual([]);
      for (const width of [390, 768, 1280, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      }
    });
  }

  const open = async (page: Page, data: unknown, search = '') => {
    await mockMe(page, () => data);
    await page.goto(ACCOUNT + search);
  };
  const status = (page: Page) => page.locator('[data-status]');

  test('the action leads where it says: the payment link, the card page, the form, the review, the logo', async ({ page }) => {
    await open(page, withLogo(BUNDLE, { offer: { quote: quote(), payUrl: 'https://pay.example/1', preparing: false } }));
    await expect(status(page).getByRole('link')).toHaveAttribute('href', 'https://pay.example/1');
    await expect(page.getByRole('region', { name: 'Your offer' })).toContainText('CHF 772.65');
    await expect(page.locator('#start form')).toHaveCount(0);

    await page.route('**/api/sponsorship/portal', (r) => r.fulfill({ status: 503, json: { ok: false, error: 'Your card can’t be changed right now.' } }));
    await open(page, withLogo({ status: 'past_due' }));
    await status(page).getByRole('button', { name: 'Update your card' }).press('Enter');
    await expect(page.getByRole('alert')).toHaveText('Your card can’t be changed right now.');
    await expect(status(page).getByRole('button', { name: 'Update your card' })).toBeEnabled();
    // Where the card and the invoices are.
    await expect(page.getByRole('heading', { name: 'Your card details and invoices' })).toBeVisible();

    for (const [data, search, heading] of [
      [withLogo(INVITED, { signedCurrent: false }), '', 'Set up your sponsorship'],
      [withLogo({}), '?change=builder-yearly', 'Change tier or how often you pay'],
      [withLogo({}), '?change=end', 'End sponsorship'],
      [withLogo({}, { fees: { inForce: null, toConfirm: yearly } }), '', 'Processing fee to confirm'],
      [withLogo(TRANSFER), '?checkout=cancelled', 'Add a card'],
      [withLogo({ ...TRANSFER, paidUntil: '2026-12-10' }), '', 'Add a card'],
      [withLogo({ status: 'ended', endedReason: 'cancelled' }), '', 'Sponsor again'],
      [withLogo({}, { logos: [] }), '', 'Logo'],
    ] as const) {
      await page.goto('about:blank');
      await open(page, data, search);
      await status(page).getByRole('link').or(status(page).getByRole('button')).press('Enter');
      await expect(page.getByRole('heading', { name: heading, exact: true }).first()).toBeFocused();
      await expect(page.getByRole('heading', { name: heading, exact: true }).first()).toBeInViewport();
    }
    await expect(page.getByLabel('Upload your logo')).toBeVisible();
  });

  test('the steps of a sponsorship being set up follow what is done, and the form is grouped by them', async ({ page }) => {
    await open(page, withLogo(INVITED, { signedCurrent: false, signer: null, logos: [] }));
    const steps = page.getByRole('list', { name: 'Steps' }).getByRole('listitem');
    await expect(steps).toHaveText(['1. PlanDone', '2. Company and billingNow', '3. Sign the agreementLater', '4. PayLater', '5. Add your logoLater']);
    await expect(page.locator('[aria-current="step"]')).toHaveText('2. Company and billingNow');
    await expect(page.locator('form legend').filter({ hasText: /^\d\./ })).toHaveText(['1. Plan', '2. Company and billing', '3. Sign the agreement', '4. Pay']);
    // The menu of the page has no payments yet, and nothing to end.
    const contents = page.getByRole('navigation', { name: 'On this page' });
    await expect(contents.locator('a[href="#h-payments"], a[href="#h-end"]')).toHaveCount(0);

    await page.goto('about:blank');
    await open(page, withLogo(PENDING, { logos: [] }));
    await expect(steps).toHaveText(['1. PlanDone', '2. Company and billingDone', '3. Sign the agreementDone', '4. PayNow', '5. Add your logoLater']);
    await expect(page.getByRole('group', { name: '4. Pay' }).getByRole('checkbox', { name: /^Confirm as Ana Muster/ })).toBeVisible();
  });

  test('the contents lead to every section by keyboard and say where you are', async ({ page, isMobile }) => {
    await open(page, withLogo({ status: 'past_due' }, { logos: [] }));
    const contents = page.getByRole('navigation', { name: 'On this page' });
    const names = ['Overview', 'Payments', 'Meetups', 'Logo', 'Add a person', 'Documents', 'End sponsorship'];
    if (isMobile) {
      const button = contents.getByRole('button', { name: 'On this page' });
      await button.focus();
      await page.keyboard.press('Enter');
      await expect(contents.getByRole('menuitem')).toHaveText(['Overview', 'Payments: Action needed', 'Meetups', 'Logo: Missing', 'Add a person', 'Documents', 'End sponsorship']);
      await expect(contents.getByRole('menuitem').first()).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(button).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(contents.getByRole('menuitem').first()).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { name: 'Payments', exact: true })).toBeFocused();
    } else {
      await expect(contents.getByRole('link')).toHaveText(['Overview', 'PaymentsAction needed', 'Meetups', 'LogoMissing', 'Add a person', 'Documents', 'End sponsorship']);
      for (const [i, name] of names.entries()) {
        const link = contents.getByRole('link').nth(i);
        await link.focus();
        await page.keyboard.press('Enter');
        const heading = page.getByRole('heading', { name, exact: true });
        await expect(heading).toBeFocused();
        await expect(heading).toBeInViewport();
        // Below the sticky header, not under it.
        expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(80);
        await expect(contents.locator('[aria-current="location"]')).toHaveText(new RegExp(`^${name}`));
        // The list stays in view.
        await expect(link).toBeInViewport({ ratio: 1 });
      }
      await page.evaluate(() => scrollTo(0, 0));
      await expect(contents.locator('[aria-current="location"]')).toHaveText('Overview');
      // It scrolls with the page on its own, without a key or a click.
      await page.getByRole('heading', { name: 'Add a person', exact: true }).evaluate((h) => scrollTo(0, h.getBoundingClientRect().top + scrollY - 100));
      await expect(contents.locator('[aria-current="location"]')).toHaveText(/^Add a person/);
    }
  });

  test('raffles show and load only when the board set them up', async ({ page }) => {
    let reads = 0;
    await page.route('**/api/sponsorship/raffles', (r) => {
      reads++;
      return r.fulfill({ json: { ok: true, eligible: true, raffles: [], terms: { open: true } } });
    });
    const meetups = [{ eventId: 'e', title: 'December meetup', date: '2026-12-10', state: 'upcoming', url: null, raffles: [{ id: 'r', prize: 'Keyboard' }] }];
    await page.route('**/api/sponsorship/coverage', (r) => r.fulfill({ json: { ok: true, once: false, checked: true, meetups } }));
    for (const rafflesShown of [undefined, false, 'true', 1]) {
      await page.goto('about:blank');
      await open(page, withLogo({}, { rafflesShown }));
      await expect(page.getByRole('region', { name: 'Meetups', exact: true }).getByText('December meetup')).toBeVisible();
      await expect(page.locator('main')).not.toContainText(/raffle/i);
    }
    expect(reads).toBe(0);
    await page.goto('about:blank');
    await open(page, withLogo({}, { rafflesShown: true }));
    await expect(page.getByRole('region', { name: 'Meetups and raffles' }).getByRole('button', { name: 'Propose a raffle' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Meetups and raffles' })).toBeVisible();
    expect(reads).toBe(1);
    expect(await axe(page)).toEqual([]);
    // Not before the sponsorship has started.
    await page.goto('about:blank');
    await open(page, withLogo(INVITED, { rafflesShown: true }));
    await expect(page.getByRole('heading', { name: 'Meetups', exact: true })).toBeVisible();
    expect(reads).toBe(1);
  });
});

test.describe('the board’s sponsors (/admin/sponsors)', () => {
  test('an outage is not a sign-out: the admin can try again, and a failed list offers the same', async ({ page }) => {
    let session = 0;
    let list = 0;
    await page.route('**/api/membership/admin/session', (route) => (session++ === 0 ? route.abort('connectionrefused') : route.fulfill({ json: { ok: true, signedIn: false } })));
    await page.route('**/api/membership/admin/login', (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<html>502 Bad Gateway</html>' }));
    await page.goto(ADMIN);
    await expect(page.getByRole('alert')).toContainText('We couldn’t reach the admin area.');
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByLabel('Password').fill('right-or-wrong');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toHaveText('We couldn’t complete sign-in. Try again in a moment.');
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled();

    await page.unrouteAll();
    await mockAdmin(page);
    await page.route('**/api/membership/admin/fees', (route) => route.fulfill({ json: { gate: { open: false, reason: 'ZurichJS covers the fees.' }, tariffs: [] } }));
    await page.route(/\/api\/membership\/admin\/sponsors(\?.*)?$/, (route) => (list++ === 0 ? route.abort('connectionrefused') : route.fallback()));
    await page.goto(ADMIN);
    await expect(page.getByRole('alert')).toContainText('We couldn’t reach the site.');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { name: 'Sponsors' })).toBeVisible();
    await expect(page.getByText('Acme AG').first()).toBeAttached();
  });

  test('recovers coverage controls after a failed write and refreshes the history and lock after a change', async ({ page }) => {
    await mockAdmin(page);
    const meetup = { id: 'jan', title: 'January meetup', date: '2027-01-13' };
    let writes = 0;
    let ended = false;
    await page.route(`**${ADMIN_API}/meetups`, (r) => r.fulfill({ json: { ok: true, meetups: [meetup] } }));
    await page.route(`**${ADMIN_API}/${BOLT.id}/coverage`, (r) => {
      if (r.request().method() === 'POST') {
        if (++writes === 1) return r.abort('connectionreset');
        ended = true; // A concurrent board change is visible on the next detail read.
      }
      return r.fulfill({ json: { ok: true, checked: true, coverage: [], locked: ended ? 'This sponsorship has ended. Its covered meetups stay as they were.' : null } });
    });
    await page.route(`**${ADMIN_API}/${BOLT.id}`, (r) =>
      !ended
        ? r.fallback()
        : r.fulfill({
            json: {
              ok: true,
              sponsor: { ...BOLT, status: 'ended', statusLabel: 'ended' },
              attention: [],
              contacts: [],
              agreements: [],
              logos: [],
              contracts: [],
              events: [{ id: 'first', type: 'meetup_covered', at: '2026-11-19T12:00:00Z', actor: { kind: 'board', id: 'admin' }, payload: {} }],
              pendingChange: null,
            },
          }),
    );
    await page.goto(ADMIN + '?id=' + BOLT.id);
    const panel = page.getByRole('region', { name: 'Covered meetups' });
    await panel.getByLabel('Add a meetup').selectOption(meetup.id);
    const add = panel.getByRole('button', { name: 'Add', exact: true });
    await add.click();
    await expect(panel.getByRole('alert')).toBeVisible();
    await expect(add).toBeEnabled();
    await add.click();
    await expect(panel.getByText('This sponsorship has ended.', { exact: false })).toBeVisible();
    await expect(add).toHaveCount(0);
    await page.getByRole('link', { name: 'Agreements and history' }).click();
    await expect(page.locator('summary', { hasText: 'Agreements and history' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: 'History' })).toContainText('Meetup confirmed as covered.');
  });

  test('raffles are offered to a sponsor with one switch, saved at once; a failed save goes back and says so', async ({ page }) => {
    await mockAdmin(page);
    let saved = false;
    let fail = true;
    const sent: unknown[] = [];
    await page.route('**/api/membership/admin/raffles?*', (r) =>
      r.fulfill({
        json: {
          ok: true,
          raffles: [],
          terms: { open: false, reason: 'The raffle terms are not approved yet.' },
          rules: { open: false, reason: '' },
          fees: { open: false, reason: '' },
          add: { draft: null, offer: 'The sponsorship has an overdue payment. Settle it first.' },
        },
      }),
    );
    await page.route(`**${ADMIN_API}/${BOLT.id}`, (r) => {
      const { attention, ...row } = { ...BOLT, rafflesEnabled: saved };
      if (r.request().method() === 'POST') {
        sent.push(r.request().postDataJSON());
        if (fail) return r.fulfill({ status: 502, json: { ok: false, error: 'The site could not confirm whether it saved this change.', outcome: 'unknown' } });
        saved = (r.request().postDataJSON() as { rafflesEnabled: boolean }).rafflesEnabled;
        return r.fulfill({ json: { ok: true, sponsor: { ...row, rafflesEnabled: saved } } });
      }
      return r.fulfill({ json: { ok: true, sponsor: row, attention, contacts: [], agreements: [], logos: [], contracts: [], events: [], pendingChange: null } });
    });
    await page.goto(ADMIN + '?id=' + BOLT.id);
    const panel = page.getByRole('region', { name: 'Raffle add-ons' });
    const offer = panel.getByRole('switch', { name: 'Offer raffles to this sponsor' });
    await expect(offer).not.toBeChecked();
    await expect(panel.getByText('While this is on, they see raffle add-ons on their page and can propose one')).toBeVisible();
    await offer.focus();
    await page.keyboard.press('Space');
    await expect(panel.getByRole('alert')).toContainText('could not confirm');
    await expect(offer).not.toBeChecked();
    fail = false;
    await page.keyboard.press('Space');
    await expect(offer).toBeChecked();
    await expect(offer).toBeFocused();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await offer.uncheck();
    await expect(offer).not.toBeChecked();
    await expect.poll(() => sent).toEqual([{ rafflesEnabled: true }, { rafflesEnabled: true }, { rafflesEnabled: false }]);
    await page.reload();
    await expect(offer).not.toBeChecked();
    expect(await axe(page)).toEqual([]);
  });

  /** The raffle API of one sponsor, as the server keeps it: what it was asked, and the raffles it has. */
  const mockRaffles = async (page: Page, over: { add?: object; status?: string; email?: { sent: boolean; contacts: number } } = {}) => {
    const email = over.email ?? { sent: true, contacts: 2 };
    await mockAdmin(page);
    let enabled = false;
    const raffles: Record<string, unknown>[] = [];
    const sent: Record<string, unknown>[] = [];
    let lose = false;
    const money = (v: string) => `CHF ${Number(v).toFixed(2)}`;
    await page.route(`**${ADMIN_API}/${BOLT.id}`, (r) => {
      const { attention, ...row } = { ...BOLT, status: over.status ?? 'active', statusLabel: over.status ?? 'active', rafflesEnabled: enabled };
      return r.fulfill({ json: { ok: true, sponsor: row, attention, contacts: [], agreements: [], logos: [], contracts: [], events: [], pendingChange: null } });
    });
    await page.route(`**${ADMIN_API}/meetups`, (r) => r.fulfill({ json: { ok: true, meetups: [{ id: 'event-dec', title: 'December meetup', date: '2026-12-09' }] } }));
    await page.route('**/api/membership/admin/raffles/preview?*', (r) => {
      const q = new URL(r.request().url()).searchParams;
      const passed = q.get('feeChoice') === 'pass_through';
      const base = Number(q.get('amountChf'));
      if (!(base >= 1)) return r.fulfill({ status: 400, json: { ok: false, error: 'Enter the amount in francs, from 1 to 10’000.', field: 'amountChf' } });
      return r.fulfill({
        json: {
          ok: true,
          preview: {
            purpose: 'Raffle add-on',
            base: money(String(base)),
            surcharge: passed ? 'CHF 12.26' : null,
            total: money(String(passed ? base + 12.26 : base)),
            totalMinor: Math.round((passed ? base + 12.26 : base) * 100),
            estimate: { tariffVersion: 'stripe-ch-2026-12', fee: 'CHF 12.26', net: 'CHF 400.00' },
          },
        },
      });
    });
    await page.route(/\/api\/membership\/admin\/raffles(\?.*)?$/, (r) => {
      if (r.request().method() === 'POST') {
        const b = r.request().postDataJSON() as Record<string, unknown>;
        sent.push(b);
        if (!raffles.some((x) => x.requestId === b.requestId)) {
          enabled = true;
          const draft = b.action === 'draft';
          raffles.unshift({
            requestId: b.requestId,
            id: 'raffle-1',
            prize: b.prize,
            quantity: b.quantity,
            eventTitle: 'December meetup',
            eventDateLabel: '9 December 2026',
            budget: 'CHF 400.00',
            fulfilment: b.fulfilment,
            stage: draft ? 'draft' : 'offered',
            stageLabel: draft ? 'Draft' : 'Offered, waiting for the sponsor',
            funding: 'unpaid',
            fundingLabel: 'Not paid',
            added: { amountChf: b.amountChf, feeChoice: b.feeChoice },
            termsVersion: draft ? null : '2026-12-01',
            accepted: false,
            quote: null,
            flags: [],
            payments: [],
            ledger: [],
            draws: [],
            entries: null,
            settlement: { state: 'nothing_yet' },
          });
        }
        if (lose) return r.fulfill({ status: 502, json: { ok: false, error: 'The site could not confirm whether it saved this change.', outcome: 'unknown' } });
        return r.fulfill({ json: { ok: true, raffle: raffles[0], email: b.action === 'draft' ? null : email } });
      }
      return r.fulfill({
        json: {
          ok: true,
          raffles,
          terms: { open: true, version: '2026-12-01' },
          rules: { open: true, version: '2026-11-30' },
          fees: { open: true, policyVersion: '2026-11-30', tariff: { version: 'stripe-ch-2026-12', rateLabel: '2.9%', fixedLabel: 'CHF 0.30' } },
          add: over.add ?? { draft: null, offer: null },
        },
      });
    });
    await page.route('**/api/membership/admin/raffles/raffle-1', (r) => {
      const b = r.request().postDataJSON() as Record<string, unknown>;
      sent.push(b);
      Object.assign(
        raffles[0]!,
        b.action === 'discard' ? { stage: 'discarded', stageLabel: 'Draft discarded' } : { stage: 'offered', stageLabel: 'Offered, waiting for the sponsor' },
      );
      return r.fulfill({ json: { ok: true, raffle: raffles[0], ...(b.action === 'offer' ? { email } : {}) } });
    });
    await page.goto(ADMIN + '?id=' + BOLT.id);
    return { panel: page.getByRole('region', { name: 'Raffle add-ons' }), sent, lose: (v: boolean) => (lose = v) };
  };

  test('the board adds a raffle and offers it: the price, fee and total first, and once after a lost answer', async ({ page }) => {
    const { panel, sent, lose } = await mockRaffles(page);
    await expect(panel.getByText('No raffle yet.')).toBeVisible();
    await expect(panel).not.toContainText('proposed yet');
    await panel.getByRole('button', { name: 'Add a raffle' }).click();
    const form = panel.getByRole('form', { name: 'Add a raffle' });
    const offer = form.getByRole('button', { name: 'Add and offer' });
    await expect(offer).toBeDisabled();
    await expect(form).toContainText('Enter the amount and check the total first.');
    await expect(form).toContainText('Saving or offering turns on “Offer raffles to this sponsor”. A draft stays hidden from them.');
    await expect(form).toContainText('The sponsor’s contacts get an email when you offer it.');
    await form.getByLabel('Amount (CHF)').fill('400');
    await expect(form.getByText('Total the sponsor pays').locator('..')).toContainText('CHF 400.00');
    await form.getByText('Sponsor covers the fees', { exact: true }).click();
    await expect(form.getByText('Processing fee the sponsor pays').locator('..')).toContainText('CHF 12.26');
    await expect(form.getByText('Total the sponsor pays').locator('..')).toContainText('CHF 412.26');
    await offer.click();
    await expect(form).toContainText('Choose an upcoming meetup.');
    expect(sent).toEqual([]);
    await form.getByLabel('Meetup', { exact: true }).selectOption('event-dec');
    await form.getByLabel('Prize', { exact: true }).fill('Mechanical keyboard');
    await form.getByLabel('How many').fill('2');
    expect(await axe(page)).toEqual([]);
    lose(true);
    await offer.click();
    await expect(form.getByRole('alert')).toContainText('We don’t know if this was saved. Try again: the raffle is added once.');
    lose(false);
    await offer.click();
    await expect(panel.getByRole('status').filter({ hasText: 'Raffle added and offered. Emailed to 2 contacts.' })).toBeFocused();
    await expect(panel.getByRole('article')).toHaveCount(1);
    await expect(panel.getByRole('article')).toContainText('2 × Mechanical keyboard');
    await expect(panel.getByRole('switch', { name: 'Offer raffles to this sponsor' })).toBeChecked();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]).toMatchObject({
      sponsorId: BOLT.id,
      action: 'offer',
      eventId: 'event-dec',
      prize: 'Mechanical keyboard',
      quantity: 2,
      fulfilment: 'zurichjs',
      amountChf: '400',
      feeChoice: 'pass_through',
      expectTotalMinor: 41_226,
    });
  });

  test('a sponsor that has not paid can have a draft prepared, and the offer says why it is off', async ({ page }) => {
    const why = 'You can offer it once their sponsorship is paid.';
    const { panel, sent } = await mockRaffles(page, { status: 'pending', add: { draft: null, offer: why } });
    await panel.getByRole('button', { name: 'Add a raffle' }).click();
    const form = panel.getByRole('form', { name: 'Add a raffle' });
    await form.getByLabel('Meetup', { exact: true }).selectOption('event-dec');
    await form.getByLabel('Prize', { exact: true }).fill('Mechanical keyboard');
    await form.getByLabel('Amount (CHF)').fill('400');
    await expect(form.getByText('Total the sponsor pays')).toBeVisible();
    await expect(form.getByRole('button', { name: 'Add and offer' })).toBeDisabled();
    await expect(form.getByRole('button', { name: 'Add and offer' })).toHaveAccessibleDescription(why);
    await form.getByText('The sponsor sends it', { exact: true }).click();
    await expect(form).toContainText('The sponsor sends the prize, so the offer has no payment.');
    await expect(form.getByLabel('Amount (CHF)')).toHaveCount(0);
    await form.getByText('ZurichJS buys it', { exact: true }).click();
    await form.getByRole('button', { name: 'Save as draft' }).click();
    await expect(panel.getByRole('status').filter({ hasText: 'Draft saved. Only the board sees it.' })).toBeFocused();
    const card = panel.getByRole('article');
    await expect(card).toContainText('Only the board sees this draft. ZurichJS covers the fees.');
    await expect(card.getByRole('button', { name: 'Offer to the sponsor' })).toBeDisabled();
    await expect(card.getByRole('button', { name: 'Offer to the sponsor' })).toHaveAccessibleDescription(why);
    expect(await axe(page)).toEqual([]);
    await card.getByRole('button', { name: 'Discard draft' }).click();
    await card.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(card).toContainText('Draft discarded');
    await expect(card.getByRole('button')).toHaveCount(0);
    expect(sent.map((b) => b.action)).toEqual(['draft', 'discard']);
  });

  test('a draft is offered with its amount and fee choice filled in, for the total shown', async ({ page }) => {
    const { panel, sent } = await mockRaffles(page);
    await panel.getByRole('button', { name: 'Add a raffle' }).click();
    const form = panel.getByRole('form', { name: 'Add a raffle' });
    await form.getByLabel('Meetup', { exact: true }).selectOption('event-dec');
    await form.getByLabel('Prize', { exact: true }).fill('Mechanical keyboard');
    await form.getByLabel('Amount (CHF)').fill('400');
    await form.getByText('Sponsor covers the fees', { exact: true }).click();
    await form.getByRole('button', { name: 'Save as draft' }).click();
    const card = panel.getByRole('article');
    await card.getByRole('button', { name: 'Offer to the sponsor' }).click();
    await expect(card.getByLabel('Amount (CHF)')).toHaveValue('400');
    await expect(card.getByRole('radio', { name: 'Sponsor covers the fees' })).toBeChecked();
    await expect(card.getByText('Total the sponsor pays').locator('..')).toContainText('CHF 412.26');
    await expect(card).toContainText('The sponsor’s contacts get an email when you offer it.');
    await card.getByRole('button', { name: 'Send offer' }).click();
    await expect(card).toContainText('Raffle offered. Emailed to 2 contacts.');
    expect(sent.at(-1)).toEqual({ action: 'offer', amountChf: '400', feeChoice: 'pass_through', expectTotalMinor: 41_226 });
  });

  for (const [email, says] of [
    [{ sent: true, contacts: 1 }, 'Raffle added and offered. Emailed to 1 contact.'],
    [{ sent: false, contacts: 1 }, 'Raffle added and offered. The email was not sent yet. The site tries again every day.'],
    [{ sent: true, contacts: 0 }, 'Raffle added and offered. Nobody was emailed, because no contact has accepted an invitation yet.'],
  ] as const)
    test(`an offer to ${email.contacts} contacts, ${email.sent ? 'sent' : 'not sent'}, says who was emailed`, async ({ page }) => {
      const { panel } = await mockRaffles(page, { email });
      await panel.getByRole('button', { name: 'Add a raffle' }).click();
      const form = panel.getByRole('form', { name: 'Add a raffle' });
      await form.getByLabel('Meetup', { exact: true }).selectOption('event-dec');
      await form.getByLabel('Prize', { exact: true }).fill('Mechanical keyboard');
      await form.getByText('The sponsor sends it', { exact: true }).click();
      await form.getByRole('button', { name: 'Add and offer' }).click();
      await expect(panel.getByRole('status').filter({ hasText: says })).toBeFocused();
    });

  test('a raffle cannot be added for an ended sponsorship, and the button says so', async ({ page }) => {
    const { panel } = await mockRaffles(page, { status: 'ended', add: { draft: 'The sponsorship has ended.', offer: 'The sponsorship has ended.' } });
    const add = panel.getByRole('button', { name: 'Add a raffle' });
    await expect(add).toBeDisabled();
    await expect(add).toHaveAccessibleDescription('The sponsorship has ended.');
  });

  test('the list shows each sponsor’s plan and status, filters by status, and opens one sponsor', async ({ page, isMobile }) => {
    const queries = await mockAdmin(page);
    await page.goto(ADMIN);
    await expect(page.getByRole('heading', { name: 'Sponsors' })).toBeVisible();
    const list = sponsorList(page, isMobile);
    const entries = list.getByRole(isMobile ? 'listitem' : 'row').filter({ has: page.getByRole('link') });
    // What needs someone comes first, although the API answers newest first.
    await expect(entries).toHaveCount(2);
    await expect(entries.nth(0)).toContainText('Bolt GmbH');
    await expect(entries.nth(0)).toContainText('Payment overdue');
    await expect(entries.nth(0)).toContainText('Bank transfer overdue');
    await expect(entries.nth(0)).toContainText('Community Builder');
    await expect(entries.nth(0)).toContainText('CHF 1’400 a quarter');
    await expect(entries.nth(0)).toContainText('31st Oct 2026');
    await expect(entries.nth(1)).toContainText('Acme AG');
    await expect(entries.nth(1)).toContainText('Active');
    await expect(entries.nth(1)).toContainText('CHF 3’000 a year');
    await expect(page.getByRole('region', { name: 'Needs action' }).getByRole('link', { name: 'Bolt GmbH' })).toBeVisible();

    // The filter chips carry the counts, and choosing one asks the API for that status.
    const status = page.getByRole('group', { name: 'Status' });
    await expect(status.getByRole('radio', { name: 'All (2)' })).toBeChecked();
    await status.getByRole('radio', { name: 'Payment overdue (1)' }).check();
    await expect(entries).toHaveCount(1);
    await expect(entries).toContainText('Bolt GmbH');
    expect(queries.at(-1)).toBe('?status=past_due');

    await list.getByRole('link', { name: 'Bolt GmbH' }).click();
    await expect(page).toHaveURL(new RegExp(`${ADMIN}\\?id=${BOLT.id}$`));
    const detail = page.getByRole('article', { name: 'Bolt GmbH' });
    await expect(detail.getByRole('heading', { name: 'Bolt GmbH' })).toBeFocused();
    await expect(detail.locator('header')).toContainText('Payment overdue');
    await expect(detail.locator('header')).toContainText('Community Builder, CHF 1’400 a quarter');
    const summary = detail.getByRole('region', { name: 'Summary' });
    await expect(summary).toContainText('By bank transfer to ZurichJS');
    await expect(summary).toContainText('31st October 2026');
    await expect(detail.getByText('Beat Beispiel')).toBeVisible();
    await expect(detail.getByText('beat@bolt.example')).toBeVisible();

    await detail.getByRole('button', { name: 'Back to sponsors' }).click();
    await expect(page).toHaveURL(new RegExp(`${ADMIN}$`));
    await expect(page.getByRole('heading', { name: 'Sponsors' })).toBeVisible();
  });

  test('a reloaded transfer can finish the same paid-until date after an uncertain write', async ({ page }) => {
    await mockAdmin(page);
    let recorded = false;
    await page.route(`**${ADMIN_API}/${BOLT.id}`, (route) =>
      route.fulfill({
        json: {
          ok: true,
          sponsor: { ...BOLT, paidUntil: '2027-12-31', paidThrough: '2027-12-30', status: recorded ? 'active' : 'pending' },
          attention: [],
          contacts: [],
          agreements: [],
          logos: [],
          contracts: [],
          events: [],
          pendingChange: null,
        },
      }),
    );
    await page.route(`**${ADMIN_API}/${BOLT.id}/payment`, (route) => {
      expect(route.request().postDataJSON()).toEqual({ paidUntil: '2027-12-31', amount: 30 });
      recorded = true;
      return route.fulfill({ json: { ok: true } });
    });
    await page.goto(`${ADMIN}?id=${BOLT.id}`);
    await page.getByRole('button', { name: 'Record a bank transfer' }).click();
    await page.getByLabel('Last day they paid for').fill('2027-12-30');
    await page.locator('input[name="amount"]').fill('30');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    const confirm = page.getByRole('button', { name: 'Yes, record it' });
    await expect(confirm).toBeVisible();
    await confirm.click();
    await expect(page.getByText(/Bank transfer recorded: paid through/)).toBeVisible();
    expect(recorded).toBe(true);
  });

  /* ---- adding a sponsor */

  const partner = (id: string, name: string, over: Record<string, unknown> = {}) => ({
    id,
    name,
    url: 'https://partner.example/',
    kinds: ['sponsor'],
    delisted: false,
    logos: { colour: { id: 'l', src: '/l.svg' }, mono: null },
    ...over,
  });
  const PARTNERS = [partner('fin', 'FIN', { logos: { colour: null, mono: null }, url: null }), partner('gyg', 'GetYourGuide'), partner('old', 'Old Co', { delisted: true })];

  /** The add form: what it posts is recorded, and `answer` says what each send gets. */
  async function mockAdd(page: Page, answer: (n: number, route: Route) => unknown, partners: unknown[] | 'failed' = PARTNERS, open: Record<string, unknown> = {}) {
    const sent: Record<string, unknown>[] = [];
    await mockAdmin(page);
    await page.route('**/api/membership/admin/partners', (r) => (partners === 'failed' ? r.abort('connectionrefused') : r.fulfill({ json: { ok: true, partners, open } })));
    await page.route(`**${ADMIN_API}/meetups`, (r) =>
      r.fulfill({
        json: {
          ok: true,
          meetups: [
            { id: 'dec', title: 'December meetup', date: '2026-12-10' },
            { id: 'jan', title: 'January meetup', date: '2027-01-13' },
          ],
        },
      }),
    );
    await page.route(`**${ADMIN_API}`, async (r) => {
      if (r.request().method() !== 'POST') return r.fallback();
      sent.push(r.request().postDataJSON());
      await answer(sent.length, r);
    });
    return sent;
  }
  const saved = (r: Route) => r.fulfill({ json: { ok: true, sponsor: { ...BOLT, companyName: 'Get Your Guide AG' }, emailed: 1 } });
  const fill = async (page: Page, company: string) => {
    await page.getByLabel('Company').fill(company);
    await page.getByLabel('Contact name').fill('Ana Muster');
    await page.getByLabel('Contact email').fill(EMAIL);
  };
  const plan = async (page: Page, tier = 'Community Supporter', cycle = /^Yearly/) => {
    await page.getByRole('radio', { name: tier }).check();
    await page.getByRole('radio', { name: cycle }).check();
  };
  const next = (page: Page) => page.getByText('What happens next').locator('xpath=following-sibling::p');

  test('inviting: the first question, the partner found by name, the summary, and one send for a double click', async ({ page }) => {
    const sent = await mockAdd(page, async (_, r) => {
      await new Promise((done) => setTimeout(done, 300));
      await saved(r);
    });
    await page.goto(ADMIN);
    await page.getByRole('link', { name: 'Add a sponsor' }).click();
    await expect(page.getByRole('heading', { name: 'Add a sponsor' })).toBeFocused();
    await expect(page.getByLabel('Company')).toHaveCount(0);
    await page.getByRole('radio', { name: 'They will pay online' }).check();
    await expect(page).toHaveURL(/add=invite$/);
    await expect(page.getByLabel('Started on')).toHaveCount(0);
    await expect(next(page)).toHaveText('Still needed: company, contact name, contact email, tier, how often they pay.');
    // Nothing is chosen for the board.
    for (const group of ['Tier', 'How often do they pay?']) await expect(page.getByRole('radiogroup', { name: group }).getByRole('radio', { checked: true })).toHaveCount(0);

    await fill(page, 'Get Your Guide AG');
    await expect(page.getByText('We’ll use GetYourGuide’s logo and link.')).toBeVisible();
    await page.getByRole('button', { name: 'Send invitation to Ana' }).click();
    await expect(page.getByRole('radio', { name: TIERS[0]!.name })).toBeFocused();
    await expect(page.getByText('Choose a tier.')).toBeVisible();
    await expect(page.getByText('Choose how often they pay.')).toBeVisible();
    expect(sent).toHaveLength(0);
    await plan(page);
    await expect(next(page)).toHaveText(
      `Ana Muster gets an email at ${EMAIL}. Get Your Guide AG signs online and pays ${feeLabel('supporter', 'yearly')} by card. Then they are a Community Supporter. The site shows them as GetYourGuide.`,
    );
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Send invitation to Ana' }).dblclick();
    await expect(page).toHaveURL(new RegExp(`id=${BOLT.id}$`));
    await expect(page.getByText('Get Your Guide AG invited. Ana Muster was emailed.')).toBeVisible();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ mode: 'invite', partnerId: 'gyg', sendEmail: true });
    expect(sent[0]).not.toHaveProperty('newPartner');
  });

  test('inviting: a new partner by default, choosing another, and choosing later when the partners fail or there are none', async ({ page }) => {
    const sent = await mockAdd(page, (_, r) => r.fulfill({ status: 400, json: { ok: false, error: 'Stop here.' } }));
    await page.goto(`${ADMIN}?add=invite`);
    await fill(page, 'Initech');
    await plan(page);
    await expect(page.getByText('We’ll add them as a new partner.')).toBeVisible();
    await page.getByRole('button', { name: 'Send invitation to Ana' }).click();
    await expect(page.getByRole('alert')).toHaveText('Stop here.');
    expect(sent.at(-1)).toMatchObject({ newPartner: true });
    expect(sent.at(-1)).not.toHaveProperty('partnerId');

    await page.getByRole('button', { name: 'Choose another' }).click();
    const select = page.getByLabel('Partner', { exact: true });
    await expect(select).toBeFocused();
    await expect(select.locator('option')).toHaveText(['New partner: Initech', 'FIN', 'GetYourGuide']);
    // A hidden partner is never offered; the company's own is said to be hidden.
    await page.getByLabel('Company').fill('Old Co');
    await expect(page.getByText('Old Co is hidden, so this sponsorship will not show on the site.')).toBeVisible();
    await page.getByLabel('Company').fill('Initech');
    await select.selectOption('fin');
    await expect(page.getByText('We’ll use FIN. You can add their logo and link under Partners.')).toBeVisible();
    await page.getByLabel('Email the contact now').uncheck();
    await page.getByRole('button', { name: 'Add without email' }).click();
    await expect.poll(() => sent.length).toBe(2);
    expect(sent.at(-1)).toMatchObject({ partnerId: 'fin', sendEmail: false });

    for (const [list, text] of [
      ['failed', 'The partners did not load. You can choose one later.'],
      [[], 'You can choose their partner later.'],
    ] as const) {
      await page.unrouteAll();
      // Without the draft of the form above.
      await page.evaluate(() => sessionStorage.clear());
      const again = await mockAdd(page, (_, r) => saved(r), list as 'failed' | []);
      await page.goto(`${ADMIN}?add=invite`);
      await fill(page, 'Initech');
      await plan(page);
      await expect(page.getByText(text)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Choose another' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Send invitation to Ana' }).click();
      await expect(page).toHaveURL(/id=/);
      expect(again[0]).not.toHaveProperty('newPartner');
      expect(again[0]).not.toHaveProperty('partnerId');
    }
  });

  test('adding a sponsor who paid: impossible dates are refused as they are typed, and the last paid day is stored as the day after', async ({ page }) => {
    const sent = await mockAdd(page, (_, r) => saved(r));
    await page.goto(`${ADMIN}?add=import`);
    await fill(page, 'Initech');
    await plan(page);
    await page.getByLabel('Started on').fill('2026-10-01');
    await page.getByLabel('Last day they paid for').fill('2026-09-30');
    await expect(page.getByText('The last paid day is before the start.')).toBeVisible();
    await page.getByRole('button', { name: 'Add and email Ana' }).click();
    await expect(page.getByLabel('Last day they paid for')).toBeFocused();
    expect(sent).toHaveLength(0);
    await page.getByLabel('Last day they paid for').fill('2026-12-31');
    await expect(next(page)).toContainText('paid through 31st December 2026.');

    // It cannot start in the future.
    await page.getByLabel('Started on').fill('2026-11-20');
    await expect(page.getByText('The start is in the future.')).toBeVisible();
    await page.getByRole('button', { name: 'Add and email Ana' }).click();
    await expect(page.getByLabel('Started on')).toBeFocused();
    expect(sent).toHaveLength(0);
    await page.getByLabel('Started on').fill('2026-11-19');
    await expect(page.getByText('The start is in the future.')).toHaveCount(0);
    await page.getByRole('radio', { name: 'Once, for chosen meetups' }).check();
    await page.getByRole('button', { name: 'Add and email Ana' }).click();
    await expect(page.getByRole('checkbox', { name: /December meetup/ })).toBeFocused();
    await page.getByRole('checkbox', { name: /December meetup/ }).check();
    await page.getByRole('checkbox', { name: /January meetup/ }).check();
    await expect(next(page)).toContainText('CHF 500 for 2 meetups (CHF 250 each), paid through 13th January 2027.');

    await page.getByRole('radio', { name: 'Yearly' }).check();
    await page.getByRole('button', { name: 'Add and email Ana' }).click();
    await expect(page).toHaveURL(/id=/);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ mode: 'import', startedAt: '2026-11-19', paidUntil: '2027-01-01', newPartner: true });
  });

  test('adding a sponsor who paid: a paid time that is over is refused as it is typed, and offered as a past sponsor', async ({ page }) => {
    const sent = await mockAdd(page, (_, r) => saved(r));
    const past: Record<string, unknown>[] = [];
    let lost = true;
    await page.route('**/api/membership/admin/partners', (r) => {
      if (r.request().method() !== 'POST') return r.fallback();
      past.push(r.request().postDataJSON());
      if (!lost) return r.fulfill({ json: { ok: true, partner: partner('initech', 'Initech') } });
      lost = false;
      return r.abort('connectionreset');
    });
    await page.route('**/admin/partners?id=*', (r) => r.fulfill({ contentType: 'text/html', body: '<h1>The partner</h1>' }));
    const offer = page.getByRole('button', { name: 'Add as a past sponsor' });
    const error = page.getByText('Their paid time is over.', { exact: true });
    await page.goto(`${ADMIN}?add=import`);
    await fill(page, 'Initech');
    await plan(page);
    await page.getByLabel('Started on').fill('2025-11-01');
    // The clock is at 19th November 2026: today is paid for, yesterday is over.
    await page.getByLabel('Last day they paid for').fill('2026-11-19');
    await expect(offer).toHaveCount(0);
    await page.getByLabel('Last day they paid for').fill('2026-11-18');
    await expect(error).toBeVisible();
    await expect(next(page)).toHaveText('Their paid time is over. Add them as a past sponsor: no sponsorship, and nobody is emailed.');
    expect(await axe(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    // The only thing left to do; nothing here offers to send an email.
    await expect(page.getByRole('button', { name: 'Add and email Ana' })).toHaveCount(0);
    await expect(page.getByLabel('Email the contact now')).toHaveCount(0);
    await page.getByLabel('Last day they paid for').press('Enter');
    expect(sent).toEqual([]);

    // One-time: over once its meetups are, so there is none left to choose.
    await page.getByRole('radio', { name: 'Once, for chosen meetups' }).check();
    await expect(page.getByText('Only meetups still to come. If theirs are over, add them as a past sponsor below.')).toBeVisible();
    await expect(offer).toBeVisible();
    await page.getByRole('checkbox', { name: /December meetup/ }).check();
    await expect(offer).toHaveCount(0);
    // An invitation is not about what was paid.
    await page.getByRole('radio', { name: /^Yearly/ }).check();
    await page.getByRole('radio', { name: 'They will pay online' }).check();
    await expect(offer).toHaveCount(0);
    await page.getByRole('radio', { name: 'They already paid us' }).check();

    await offer.click();
    await expect(page.getByRole('alert')).toHaveText('We don’t know if this worked. Try again: nobody is added twice.');
    await offer.dblclick();
    await expect(page).toHaveURL(/\/admin\/partners\?id=initech$/);
    expect(past).toEqual([
      { pastSponsor: true, name: 'Initech' },
      { pastSponsor: true, name: 'Initech' },
    ]);
    expect(sent).toEqual([]);
    // Done: the next one starts empty.
    await page.goto(`${ADMIN}?add=import`);
    await expect(page.getByLabel('Company')).toHaveValue('');
  });

  test('adding a sponsor who paid: the server’s refusal offers the same, and one that was sent can be sent again', async ({ page }) => {
    const over = { ok: false, error: 'Their paid time is over.', field: 'paidUntil' };
    const sent = await mockAdd(page, (n, r) =>
      n === 1
        ? r.fulfill({ status: 400, json: over })
        : n === 2
          ? r.abort('connectionreset')
          : r.fulfill({ status: 409, json: { ok: false, error: `${EMAIL} already belongs to a sponsorship.`, field: 'contactEmail', sponsorId: BOLT.id } }),
    );
    await page.goto(`${ADMIN}?add=import`);
    await fill(page, 'GetYourGuide');
    await plan(page);
    await page.getByLabel('Started on').fill('2025-11-01');
    await page.getByLabel('Last day they paid for').fill('2026-11-19');
    await page.getByRole('button', { name: 'Add and email Ana' }).click();
    await expect(page.getByLabel('Last day they paid for')).toBeFocused();
    await expect(page.getByRole('button', { name: 'Add as a past sponsor' })).toBeVisible();
    await page.getByLabel('Last day they paid for').fill('2026-11-20');
    await page.getByLabel('Last day they paid for').fill('2026-11-19');
    await page.getByRole('button', { name: 'Add and email Ana' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    // Midnight passes: what may be saved can still be found.
    await page.clock.setFixedTime('2026-11-20T10:00:00+01:00');
    await page.getByRole('button', { name: 'Add and email Ana' }).click();
    await expect(page.getByRole('button', { name: 'Open that sponsorship' })).toBeVisible();
    expect(sent).toHaveLength(3);
  });

  test('adding a sponsorship from a partner: the partner and company are filled in, over a reload and when the list fails', async ({ page }) => {
    const sent = await mockAdd(page, (_, r) => saved(r));
    await page.goto(`${ADMIN}?add=new&partner=gyg&company=Get+Your+Guide+Holding`);
    await page.getByRole('radio', { name: 'They will pay online' }).check();
    await expect(page.getByLabel('Company')).toHaveValue('Get Your Guide Holding');
    await expect(page.getByText('We’ll use GetYourGuide’s logo and link.')).toBeVisible();
    await expect(page.getByText('We kept what you typed.')).toHaveCount(0);
    await expect(page).toHaveURL(/add=invite&partner=gyg/);
    await page.getByLabel('Contact name').fill('Ana Muster');
    await page.reload();
    await expect(page.getByText('We kept what you typed.')).toBeVisible();
    await expect(page.getByLabel('Contact name')).toHaveValue('Ana Muster');
    await page.getByRole('button', { name: 'Start again' }).click();
    await expect(page.getByLabel('Company')).toHaveValue('Get Your Guide Holding');
    await expect(page.getByLabel('Contact name')).toHaveValue('');
    expect(await axe(page)).toEqual([]);

    await page.unrouteAll();
    const again = await mockAdd(page, (_, r) => saved(r), 'failed');
    await page.reload();
    await expect(page.getByText('We’ll use the partner you chose.')).toBeVisible();
    await page.getByLabel('Contact name').fill('Ana Muster');
    await page.getByLabel('Contact email').fill(EMAIL);
    await plan(page);
    await page.getByRole('button', { name: 'Send invitation to Ana' }).click();
    await expect(page).toHaveURL(/id=/);
    expect(sent).toEqual([]);
    expect(again[0]).toMatchObject({ partnerId: 'gyg', companyName: 'Get Your Guide Holding' });
  });

  test('adding a sponsor: the first empty field is focused, a failed send keeps the form, and a used contact can be opened', async ({ page }) => {
    const sent = await mockAdd(page, (n, r) =>
      n === 1
        ? r.abort('connectionreset')
        : r.fulfill({ status: 409, json: { ok: false, error: `${EMAIL} already belongs to a sponsorship.`, field: 'contactEmail', sponsorId: BOLT.id } }),
    );
    await page.goto(`${ADMIN}?add=invite`);
    await page.getByRole('button', { name: 'Send invitation' }).click();
    await expect(page.getByLabel('Company')).toBeFocused();
    expect(sent).toHaveLength(0);
    await fill(page, 'Initech');
    await plan(page);
    await page.getByRole('button', { name: 'Send invitation to Ana' }).click();
    await expect(page.getByRole('alert')).toHaveText('We don’t know if this worked. Try again: nobody is added twice.');
    await expect(page.getByLabel('Company')).toHaveValue('Initech');
    await page.getByRole('button', { name: 'Send invitation to Ana' }).click();
    await expect(page.getByLabel('Contact email')).toBeFocused();
    await expect(page.getByText(`${EMAIL} already belongs to a sponsorship.`)).toBeVisible();
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Open that sponsorship' }).click();
    await expect(page).toHaveURL(new RegExp(`id=${BOLT.id}$`));
  });

  test('adding a sponsor: a partner with a sponsorship is said, can be opened, and gets a second one only on purpose', async ({ page }) => {
    const open = { fin: { id: BOLT.id, companyName: 'FIN', status: 'pending' } };
    const sent = await mockAdd(page, (_, r) => saved(r), PARTNERS, open);
    await page.goto(`${ADMIN}?add=invite`);
    await fill(page, 'fin gmbh');
    await plan(page);
    await expect(page.getByText('FIN already has a sponsorship')).toBeVisible();
    await expect(page.getByText('Waiting for payment.')).toBeVisible();
    await expect(next(page)).toHaveText('Still needed: whether to add another sponsorship.');
    await page.getByRole('button', { name: 'Send invitation to Ana' }).click();
    await expect(page.getByText('Open their sponsorship, or say you want another one.')).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Add another one' })).toBeFocused();
    expect(sent).toHaveLength(0);
    expect(await axe(page)).toEqual([]);
    await page.getByRole('checkbox', { name: 'Add another one' }).check();
    // It was meant for this partner only.
    await page.getByLabel('Company').fill('GetYourGuide');
    await expect(page.getByRole('checkbox', { name: 'Add another one' })).toHaveCount(0);
    await page.getByLabel('Company').fill('FIN');
    await page.getByRole('button', { name: 'Send invitation to Ana' }).click();
    await expect(page).toHaveURL(/id=/);
    expect(sent[0]).toMatchObject({ partnerId: 'fin', another: true });

    await page.goto(`${ADMIN}?add=invite`);
    await fill(page, 'FIN');
    await page.getByRole('button', { name: 'Open their sponsorship' }).click();
    await expect(page).toHaveURL(new RegExp(`id=${BOLT.id}$`));
    expect(sent).toHaveLength(1);
    // Opened on purpose: the next one starts empty.
    await page.goto(`${ADMIN}?add=invite`);
    await expect(page.getByLabel('Company')).toHaveValue('');
  });

  test('adding a sponsor: the answers survive a reload, going back and an expired session, and are forgotten when left', async ({ page }) => {
    const sent = await mockAdd(page, (_, r) => r.fulfill({ status: 401, json: { ok: false, error: 'Sign in to the admin area.' } }));
    await page.route('**/api/membership/admin/login', (r) => r.fulfill({ json: { ok: true } }));
    await page.route('**/api/membership/admin/logout', (r) => r.fulfill({ json: { ok: true } }));
    await page.goto(ADMIN);
    await page.getByRole('link', { name: 'Add a sponsor' }).click();
    await page.getByRole('radio', { name: 'They already paid us' }).check();
    await fill(page, 'Initech');
    await plan(page, 'Community Friend', /^Monthly/);
    await page.getByLabel('Started on').fill('2026-10-01');
    await page.getByLabel('Last day they paid for').fill('2026-12-31');
    await page.locator('summary', { hasText: 'Add a note or message' }).click();
    await page.getByLabel('Note for the board (optional)').fill('Met at the conference');
    await page.getByLabel('Email the contact now').uncheck();
    const filled = async () => {
      await expect(page.getByText('We kept what you typed.')).toBeVisible();
      await expect(page.getByLabel('Company')).toHaveValue('Initech');
      await expect(page.getByLabel('Contact name')).toHaveValue('Ana Muster');
      await expect(page.getByLabel('Contact email')).toHaveValue(EMAIL);
      await expect(page.getByRole('radio', { name: 'Community Friend' })).toBeChecked();
      await expect(page.getByRole('radio', { name: /^Monthly/ })).toBeChecked();
      await expect(page.getByLabel('Started on')).toHaveValue('2026-10-01');
      await expect(page.getByLabel('Last day they paid for')).toHaveValue('2026-12-31');
      await expect(page.locator('textarea[name="notes"]')).toHaveValue('Met at the conference');
      await expect(page.getByLabel('Email the contact now')).not.toBeChecked();
    };
    await page.reload();
    await filled();
    expect(await axe(page)).toEqual([]);
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Sponsors', exact: true })).toBeFocused();
    await page.goForward();
    await filled();
    await page.getByRole('button', { name: 'Add without email' }).click();
    await page.getByLabel('Password').fill('x');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await filled();
    expect(sent).toHaveLength(1);

    const asked: boolean[] = [];
    page.on('dialog', (d) => void (asked.push(true), asked.length === 1 ? d.dismiss() : d.accept()));
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByLabel('Company')).toHaveValue('Initech');
    await page.getByRole('button', { name: 'Back to sponsors' }).click();
    await page.goto(`${ADMIN}?add=import`);
    await expect(page.getByLabel('Company')).toHaveValue('');
    expect(asked).toHaveLength(2);
  });

  test('a logo and a website from the sponsor page go on the site in one step, and replace nothing unsaid', async ({ page }) => {
    await mockAdmin(page);
    const logo = { id: 'up-1', filename: 'bolt.svg', bytes: 90, contentType: 'image/svg+xml', uploadedBy: 'board', uploadedAt: '2026-11-20T10:00:00.000Z' };
    const row = { ...BOLT, partnerId: 'bolt', website: null as string | null };
    const logos: unknown[] = [];
    const bolt = { ...partner('bolt', 'Bolt', { url: null, logos: { colour: null, mono: null } }), updatedAt: '2026-11-01T00:00:00.000Z' } as Record<string, unknown>;
    const sent: unknown[] = [];
    await page.route(`**${ADMIN_API}/${BOLT.id}`, (r) => {
      if (r.request().method() === 'POST') row.website = `https://${(r.request().postDataJSON() as { website: string }).website}/`;
      const { attention: _attention, ...sponsor } = row;
      return r.fulfill({ json: { ok: true, sponsor, attention: [], contacts: [], agreements: [], logos, contracts: [], events: [], pendingChange: null } });
    });
    await page.route(`**${ADMIN_API}/${BOLT.id}/logos`, (r) => {
      if (!r.request().postData()?.includes('<svg')) return r.fulfill({ status: 400, json: { ok: false, error: 'Upload the logo as SVG, PNG or WebP.', field: 'file' } });
      logos.unshift(logo);
      return r.fulfill({ json: { ok: true, logo } });
    });
    await page.route(/\/api\/membership\/admin\/partners(\/.*)?$/, (r) => {
      if (r.request().method() === 'POST') {
        const body = r.request().postDataJSON() as Record<string, unknown>;
        sent.push(body);
        if (body.logoId) bolt.logos = { colour: { id: `p-${sent.length}`, filename: 'bolt.svg', bytes: 90, src: '/l.svg' }, mono: null };
        else bolt.url = body.url;
      }
      return r.fulfill({ json: { ok: true, partner: bolt, partners: [bolt], open: {} } });
    });
    await page.goto(`${ADMIN}?id=${BOLT.id}`);
    const section = page.getByRole('region', { name: 'Logos' });
    const file = (name: string, body: Buffer) => section.locator('input[type="file"]').setInputFiles({ name, mimeType: 'image/svg+xml', buffer: body });
    await file('photo.jpg', Buffer.from([0xff, 0xd8, 0xff]));
    await section.getByRole('button', { name: 'Upload logo' }).click();
    const error = section.getByText('Upload the logo as SVG, PNG or WebP.');
    await expect(error).toBeVisible();
    await expect(page.locator('[aria-live]').filter({ hasText: 'Upload the logo as SVG, PNG or WebP.' })).toHaveCount(1);
    await file('bolt.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    await section.getByRole('button', { name: 'Upload logo' }).click();
    await section.getByRole('button', { name: 'Use it on the site' }).click();
    await expect(section.getByText('bolt.svg is now Bolt’s logo.')).toBeVisible();
    await expect(section.getByText('The site uses this logo.')).toBeVisible();
    expect(sent).toEqual([{ sponsorId: BOLT.id, logoId: 'up-1' }]);

    const details = page.getByRole('region', { name: 'Details and notes' });
    const website = async (v: string) => {
      await details.getByRole('button', { name: 'Edit details' }).click();
      await details.getByLabel('Website (optional)').fill(v);
      await details.getByRole('button', { name: 'Save details' }).click();
    };
    await website('bolt.example');
    await expect(details.getByText('The site does not link Bolt to their website.')).toBeVisible();
    await details.getByRole('button', { name: 'Use their website on the site' }).click();
    await expect(details.getByText('The site links Bolt to https://bolt.example/.')).toBeVisible();
    expect(sent.at(-1)).toEqual({ url: 'https://bolt.example/', updatedAt: '2026-11-01T00:00:00.000Z' });
    await website('new.example');
    await expect(details.getByText('The site links Bolt to https://bolt.example/.')).toBeVisible();
    await details.getByRole('button', { name: 'Replace it with their new website' }).click();
    await expect(details.getByText('The site links Bolt to https://new.example/.')).toBeVisible();

    // A partner with another logo: what is there is said, and only the button replaces it.
    bolt.logos = { colour: { id: 'other', filename: 'other.svg', bytes: 5, src: '/l.svg' }, mono: null };
    await page.reload();
    await file('bolt.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    await section.getByRole('button', { name: 'Upload logo' }).click();
    await expect(section.getByText('The site still shows other.svg.')).toBeVisible();
    expect(await axe(page)).toEqual([]);
    await section.getByRole('button', { name: 'Replace the logo on the site' }).first().click();
    await expect.poll(() => sent.at(-1)).toEqual({ sponsorId: BOLT.id, logoId: 'up-1', replaces: 'other' });
  });

  test('the sponsor list has no axe violations', async ({ page, isMobile }) => {
    await mockAdmin(page);
    await page.goto(ADMIN);
    await expect(sponsorList(page, isMobile).getByRole('link', { name: 'Bolt GmbH' })).toBeVisible();
    expect(await axe(page)).toEqual([]);
  });
});

test('the sponsorship agreement: one h1, every tier with the fees of the fees module, and not indexed', async ({ page }) => {
  await page.goto(AGREEMENT.path);
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sponsorship agreement');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  const tiers = page.getByRole('region', { name: 'Tiers, fees and benefits' }).getByRole('listitem');
  await expect(tiers).toHaveCount(TIERS.length);
  for (const t of TIERS) {
    const fees = CYCLES.map((c) => feeLabel(t.key, c.key)).join(', ');
    await expect(tiers.filter({ has: page.getByRole('heading', { name: t.name, exact: true }) })).toContainText(`${fees}.`);
  }
  // The literal the page must show for one tier, so a change to the fees module is noticed here too.
  await expect(tiers.filter({ hasText: 'Community Champion' })).toContainText('CHF 750 a month, CHF 2’100 a quarter, CHF 7’500 a year, CHF 1’000 for one meetup.');
});

const RAFFLE_PAGES = [
  ['Raffle terms', SPONSOR_POLICY.raffleTerms.url, ['Raffle rules', '/raffle/rules'], 'The sponsor or ZurichJS proposes a prize for an upcoming meetup.', '1st December 2026'],
  [
    'Raffle rules',
    SPONSOR_POLICY.raffleRules.url,
    ['privacy policy', '/policies/privacy-policy#raffle-entries'],
    '90 days after the prize is delivered or the raffle is cancelled',
    '30th November 2026',
  ],
] as const;
for (const [title, url, [linkText, href], text, version] of RAFFLE_PAGES)
  test(`${title}: one h1, the approved version, not indexed, no horizontal scroll, no axe violations`, async ({ page }) => {
    const path = new URL(url).pathname;
    expect((await page.goto(path))?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', url);
    await expect(page.getByText(`Version of ${version}.`)).toBeVisible();
    const main = page.getByRole('main');
    await expect(main).toContainText(text);
    await expect(main.locator(`a[href="${href}"]`)).toHaveText(new RegExp(`^${linkText}$`, 'i'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    expect(await axe(page)).toEqual([]);
  });

test('the privacy policy covers raffle entries, where the raffle rules link to it', async ({ page }) => {
  await page.goto('/policies/privacy-policy#raffle-entries');
  await expect(page.getByRole('heading', { name: 'Raffle Entries', exact: true })).toBeInViewport();
  expect(await axe(page)).toEqual([]);
});

test('a raffle entry page: entering needs a name, an email and the rules; the answer never says whether the email entered before; no axe violations', async ({ page }) => {
  const sent: Record<string, unknown>[] = [];
  await page.route('**/api/raffle/info?*', (route) =>
    route.fulfill({
      json: {
        ok: true,
        raffle: {
          id: 'r-1',
          prize: 'Mechanical keyboard',
          quantity: 1,
          eventTitle: 'ZurichJS Meetup December',
          eventDateLabel: '9th December 2026',
          sponsorName: 'Acme AG',
          state: 'open',
          closesAt: '2026-12-09T19:30:00.000Z',
          rulesUrl: SPONSOR_POLICY.raffleRules.url,
          winningCodes: [],
        },
      },
    }),
  );
  await page.route('**/api/raffle/entries', async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto('/raffle?r=r-1');
  await expect(page.getByRole('heading', { name: 'Mechanical keyboard' })).toBeVisible();
  await expect(page.getByText('Raffle supported by Acme AG.')).toBeVisible();
  await expect(page.locator(`a[href="${SPONSOR_POLICY.raffleRules.url}"]`)).toHaveText(['Raffle rules', 'raffle rules']);
  const submit = page.getByRole('button', { name: 'Enter', exact: true });
  await submit.click();
  await expect(page.getByText('Accept the raffle rules to enter.', { exact: true })).toBeVisible();
  expect(sent).toEqual([]);
  expect(await axe(page)).toEqual([]);
  await page.getByLabel('Name or nickname').fill('Kim');
  await page.getByLabel('Email', { exact: true }).fill('kim@example.com');
  await page.getByRole('checkbox').check();
  await submit.click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  expect(sent).toEqual([{ raffleId: 'r-1', name: 'Kim', email: 'kim@example.com', rules: true, share: false, company: '' }]);
});
