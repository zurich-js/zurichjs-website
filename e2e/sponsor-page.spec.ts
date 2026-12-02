/**
 * The layout of /partners/account: each meetup with its raffles, the invoices, long values and file
 * names, and every button on one line. Data: fixtures/sponsor-page.ts. The sign-in, the status and the
 * forms are in sponsorship.spec.ts, the loading of card and invoices in sponsor-invoices.spec.ts.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { BUSY, LONG_FILE, ONCE, PENDING, account, failed, invoices, meetup, openAccount, raffle, raffles } from './fixtures/sponsor-page.ts';

const axe = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const section = (page: Page) => page.getByRole('region', { name: 'Meetups and raffles' });
const meetupItem = (page: Page, title: string) =>
  section(page)
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { level: 3, name: title }) });
const raffleItem = (page: Page, id: string) => section(page).locator(`li:has(> div > #raffle-${id})`);
const covered = (...meetups: object[]) => ({ ok: true, once: false, checked: true, meetups });

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (e) => expect.soft(e.message, 'no error on the page').toBeNull());
});

test.describe('meetups with their raffles', () => {
  test('each meetup has its page, a line before the next, and its own raffles with their own state, amount and button', async ({ page }) => {
    await openAccount(page, BUSY);
    const december = meetupItem(page, 'ZurichJS Meetup December');
    const link = december.getByRole('link', { name: 'View event ZurichJS Meetup December', exact: true });
    await expect(link).toHaveAttribute('href', '/events/meetup-2026-12-09');
    const disc = link.locator('span[aria-hidden]');
    expect(await disc.boundingBox()).toMatchObject({ width: 48, height: 48 });
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    const lines = await section(page)
      .locator(':scope > ul > li')
      .evaluateAll((all) => all.map((li) => `${getComputedStyle(li).borderTopWidth}/${getComputedStyle(li).borderBottomWidth}`));
    expect(lines.length).toBe(4);
    expect(lines.filter((l) => l !== '0px/0px').length).toBe(3);

    const paid = raffleItem(page, 'paid');
    await expect(paid).toContainText('Paid, we are setting it up');
    await expect(paid).toContainText('CHF 413.80');
    await expect(paid.getByRole('button').or(paid.getByRole('link', { name: /pay/i }))).toHaveCount(0);
    await expect(paid).toContainText('The number of people who took part shows here after the raffle.');
    const topay = raffleItem(page, 'topay');
    await expect(topay).toContainText('Waiting for your payment');
    await expect(topay.getByRole('link', { name: 'Pay CHF 800.00 by card for 2 × Conference ticket' })).toHaveAttribute('href', 'https://pay.example/topay');
    await expect(december.getByRole('list', { name: 'Raffles at ZurichJS Meetup December' }).getByRole('heading', { level: 4 })).toHaveText([
      'Mechanical keyboard',
      '2 × Conference ticket',
    ]);
    await expect(december.getByRole('button', { name: 'Propose a raffle for ZurichJS Meetup December' })).toBeVisible();

    const january = meetupItem(page, 'ZurichJS Meetup January');
    await expect(january.getByRole('button', { name: 'Accept the offer for Noise-cancelling headphones' })).toBeDisabled();
    await january.getByText('Raffles that did not go ahead (1)').click();
    await expect(raffleItem(page, 'declined')).toContainText('We cannot deliver a goat.');
    // Postponed: no proposal. A drawn raffle keeps its past meetup in view; the others are folded.
    await expect(meetupItem(page, 'ZurichJS Meetup February').getByRole('button')).toHaveCount(0);
    await expect(raffleItem(page, 'drawn')).toContainText('42 people took part.');
    await expect(raffleItem(page, 'moved')).toBeHidden();
    await section(page).getByText('Show past meetups (3)').click();
    await expect(raffleItem(page, 'moved')).toContainText('Cancelled, refunded');
    await expect(meetupItem(page, 'ZurichJS Meetup August')).toContainText('Your sponsorship does not list this meetup.');
    expect(await axe(page)).toEqual([]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  test('every stage and funding: only an offer that is not paid can be accepted or paid, and the contents say so', async ({ page }) => {
    const all = (['proposed', 'offered', 'ready', 'open', 'closed', 'drawn', 'fulfilled', 'on_hold', 'declined', 'cancelled'] as const).flatMap((stage) =>
      (['unpaid', 'paid', 'refund_pending', 'refunded', 'in_kind'] as const).flatMap((funding) =>
        (['zurichjs', 'in_kind'] as const).flatMap((fulfilment) =>
          [true, false].map((accepted) =>
            raffle(
              `${stage}-${funding}-${fulfilment}-${accepted}`,
              '2026-12-09',
              { stage, funding, fulfilment, accepted },
              { entries: ['open', 'closed', 'drawn', 'fulfilled'].includes(stage) ? 7 : null },
            ),
          ),
        ),
      ),
    );
    await openAccount(page, { coverage: covered(meetup('2026-12-09')), raffles: raffles(all) });
    await expect(section(page).locator('[id^="raffle-"]')).toHaveCount(all.length);
    const seen = await section(page)
      .locator('li:has(> div > [id^="raffle-"])')
      .evaluateAll((items) =>
        items.map((li) => ({ id: li.querySelector('h4')!.id, text: li.textContent, button: [...li.querySelectorAll('button, a[href^="https://pay"]')].map((x) => x.textContent) })),
      );
    for (const r of all) {
      const { text, button } = seen.find((x) => x.id === `raffle-${r.id}`)!;
      const expected = { accept: ['Accept the offer', 'Withdraw'], pay: ['Pay CHF 413.80'], send: [], none: r.stage === 'proposed' ? ['Withdraw'] : [] }[r.next ?? 'none'];
      expect(button.length, r.id).toBe(expected.length);
      expected.forEach((label, i) => expect(button[i], r.id).toContain(label));
      if (['paid', 'refund_pending', 'refunded'].includes(r.funding)) expect(text, r.id).not.toMatch(/waiting for you|Accept the offer|Pay CHF/);
      expect(/took part\./.test(text), r.id).toBe(['closed', 'drawn', 'fulfilled'].includes(r.stage));
      // A number only once it is over.
      if (r.stage === 'open') expect(text, r.id).not.toContain('7');
    }
    expect(await axe(page)).toEqual([]);
  });

  test('1, 12 and no meetups; past, cancelled, postponed and unlisted say so in words', async ({ page }) => {
    const twelve = Array.from({ length: 12 }, (_, i) => meetup(`2027-${String(i + 1).padStart(2, '0')}-10`));
    await openAccount(page, { coverage: covered(...twelve) });
    await expect(section(page).getByRole('heading', { level: 3 }).filter({ visible: true })).toHaveCount(4);
    const more = section(page).locator('summary').filter({ hasText: 'Show later meetups (8)' });
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(section(page).getByRole('heading', { level: 3 }).filter({ visible: true })).toHaveCount(12);
    await expect(more).toBeFocused();
    expect(await axe(page)).toEqual([]);

    await page.goto('about:blank');
    await openAccount(page, {
      coverage: covered(
        meetup('2026-12-09', { state: 'cancelled' }),
        meetup('2027-01-13', { state: 'moved' }),
        meetup('2027-02-10', { state: 'unknown', url: null }),
        meetup('2026-11-05'),
        meetup('2026-10-08'),
      ),
    });
    const items = section(page).locator(':scope > ul > li');
    await expect(items).toHaveCount(3);
    for (const [i, word] of ['Cancelled', 'Postponed', 'No longer listed'].entries()) await expect(items.nth(i)).toContainText(word);
    await expect(items.nth(2).getByRole('link')).toHaveCount(0);
    await expect(section(page).getByText('Show past meetups (2)')).toBeVisible();

    // Only past ones: the last is in view.
    await page.goto('about:blank');
    await openAccount(page, { me: account(ONCE, { rafflesShown: false }), coverage: { ...covered(meetup('2026-11-05'), meetup('2026-10-08')), once: true } });
    const plain = page.getByRole('region', { name: 'Meetups', exact: true });
    await expect(plain.getByRole('heading', { level: 3 }).filter({ visible: true })).toHaveText(['ZurichJS Meetup November']);
    await expect(plain).not.toContainText(/raffle/i);

    await page.goto('about:blank');
    await openAccount(page);
    await expect(section(page)).toContainText('No meetups are confirmed for your sponsorship yet.');
    await expect(section(page).getByRole('button', { name: 'Propose a raffle' })).toBeVisible();
    expect(await axe(page)).toEqual([]);
  });

  test('meetups and raffles fail, are refused and load slowly on their own, and each works without the other', async ({ page }) => {
    let tries = 0;
    await openAccount(page, { ...BUSY, coverage: () => (tries++ ? (BUSY.coverage as object) : failed('We couldn’t load your meetups right now.')) });
    await expect(section(page).getByRole('alert')).toHaveText('We couldn’t load your meetups right now.');
    // Every raffle is under its own meetup; nothing is said about a list that did not load.
    for (const id of ['paid', 'topay', 'offer', 'drawn']) await expect(raffleItem(page, id)).toBeVisible();
    await expect(section(page)).not.toContainText('does not list this meetup');
    await expect(raffleItem(page, 'topay').getByRole('link', { name: /^Pay CHF 800/ })).toBeVisible();
    await raffleItem(page, 'offer').getByRole('checkbox').check();
    expect(await axe(page)).toEqual([]);
    await section(page).getByRole('button', { name: 'Try again' }).press('Enter');
    await expect(
      section(page)
        .getByRole('link', { name: /^View event/ })
        .first(),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Meetups and raffles' })).toBeFocused();
    // What was ticked stays ticked when the meetups arrive.
    await expect(raffleItem(page, 'offer').getByRole('checkbox')).toBeChecked();

    await page.goto('about:blank');
    let reads = 0;
    await openAccount(page, {
      coverage: covered(meetup('2026-12-09', { raffles: [{ id: 'paid', prize: 'Mechanical keyboard' }] })),
      raffles: () => (reads++ ? (BUSY.raffles as object) : failed('Your raffles are not available.', 403)),
    });
    await expect(section(page).getByRole('alert')).toHaveText('Your raffles are not available.');
    await expect(meetupItem(page, 'ZurichJS Meetup December')).toContainText('Raffle: Mechanical keyboard');
    await expect(section(page).getByRole('link', { name: 'View event ZurichJS Meetup December' })).toBeVisible();
    await section(page).getByRole('button', { name: 'Load the raffles again' }).press('Enter');
    await expect(raffleItem(page, 'paid')).toBeVisible();

    await page.goto('about:blank');
    await openAccount(page, { ...BUSY, coverage: () => new Promise<object>(() => {}) });
    await expect(section(page).getByRole('status').filter({ hasText: 'Loading your meetups…' })).toBeVisible();
    await expect(raffleItem(page, 'topay').getByRole('link', { name: /^Pay CHF 800/ })).toBeVisible();

    await page.goto('about:blank');
    await openAccount(page, { coverage: failed('No meetups.'), raffles: failed('No raffles.'), invoices: failed('No invoices.'), card: failed('No card.') });
    await expect(section(page).getByRole('alert')).toHaveText(['No meetups.', 'No raffles.']);
    await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
    expect(await axe(page)).toEqual([]);
  });

  test('the links of our emails open the right raffle, also one in a folded meetup', async ({ page, isMobile }) => {
    for (const [search, id] of [
      ['?raffle=offer', 'offer'],
      ['#raffle-topay', 'topay'],
      ['?raffle=moved', 'moved'],
      ['#raffle-declined', 'declined'],
    ] as const) {
      await page.goto('about:blank');
      await openAccount(page, BUSY, search);
      await expect(page.locator(`#raffle-${id}`)).toBeFocused();
      await expect(raffleItem(page, id)).toBeInViewport();
      // Below the sticky header, not under it.
      expect((await page.locator(`#raffle-${id}`).boundingBox())!.y, search).toBeGreaterThanOrEqual(70);
    }
    // A link followed on the page.
    await page.evaluate(() => (location.hash = '#raffle-moved'));
    await expect(page.locator('#raffle-moved')).toBeFocused();
    // The contents still lead there, and say that something waits.
    const contents = page.getByRole('navigation', { name: 'On this page' });
    if (isMobile) {
      await contents.getByRole('button').click();
      await contents.getByRole('menuitem', { name: 'Meetups and raffles: To do' }).click();
    } else await contents.getByRole('link', { name: 'Meetups and raffles To do' }).click();
    await expect(page.getByRole('heading', { name: 'Meetups and raffles' })).toBeFocused();
  });

  test('back from paying: the page says the payment shows once it is confirmed, then each raffle says its own state', async ({ page }) => {
    let paid = false;
    const list = () => raffles([raffle('r', '2026-12-09', paid ? { accepted: true, funding: 'paid' } : { accepted: true })]);
    await openAccount(page, { coverage: covered(meetup('2026-12-09')), raffles: list }, '?raffle=paid');
    const notice = section(page).getByRole('status').filter({ hasText: 'Thank you. Your raffle shows the payment once Stripe confirms it.' });
    await expect(notice).toBeFocused();
    await expect(page).toHaveURL(/\/partners\/account$/);
    paid = true;
    await notice.getByRole('button', { name: 'Check again' }).press('Enter');
    // Another raffle still to pay, or a paused one, changes nothing about the note.
    await expect(notice).toBeVisible();
    await expect(raffleItem(page, 'r')).toContainText('Paid, we are setting it up');
    expect(await axe(page)).toEqual([]);
  });

  test('accepting, a payment link that was not made, and proposing for one meetup, by keyboard', async ({ page }) => {
    let state: 'offer' | 'accepted' | 'linked' = 'offer';
    const sent: Record<string, unknown>[] = [];
    await openAccount(page, {
      coverage: covered(meetup('2026-12-09')),
      raffles: () => raffles([raffle('r', '2026-12-09', { accepted: state !== 'offer' }, state === 'accepted' ? { payUrl: null } : {})]),
    });
    await page.route('**/api/sponsorship/raffles/r', (r) => {
      sent.push(r.request().postDataJSON() as Record<string, unknown>);
      state = state === 'offer' ? 'accepted' : 'linked';
      return r.fulfill({ json: { ok: true, raffle: {} } });
    });
    const item = raffleItem(page, 'r');
    await item.getByRole('checkbox').press('Space');
    await item.getByRole('button', { name: /^Accept the offer/ }).press('Enter');
    await expect(section(page).getByRole('status').filter({ hasText: 'Terms accepted.' })).toBeFocused();
    await item.getByRole('button', { name: 'Get the payment link for Mechanical keyboard' }).press('Enter');
    await expect(item.getByRole('link', { name: /^Pay CHF 413.80/ })).toBeVisible();
    expect(sent).toEqual([1, 2].map(() => ({ action: 'accept', quoteId: 'q-r', termsVersion: '2026-12-01', confirm: true })));

    await page.route('**/api/sponsorship/raffles', (r) => {
      if (r.request().method() !== 'POST') return r.fallback();
      sent.push(r.request().postDataJSON() as Record<string, unknown>);
      return r.fulfill({ json: { ok: true, raffle: {} } });
    });
    const open = section(page).getByRole('button', { name: 'Propose a raffle for ZurichJS Meetup December' });
    await open.press('Enter');
    await expect(section(page).getByRole('heading', { name: 'Propose a raffle for ZurichJS Meetup December' })).toBeFocused();
    await expect(section(page).getByLabel('Meetup', { exact: true })).toHaveCount(0);
    await section(page).getByRole('button', { name: 'Cancel' }).press('Enter');
    await expect(open).toBeFocused();
    await open.press('Enter');
    await section(page).getByLabel('Prize', { exact: true }).fill('A book');
    await section(page).getByLabel('Budget (CHF)').fill('40');
    await section(page).getByRole('button', { name: 'Send the proposal' }).press('Enter');
    await expect(section(page).getByRole('status').filter({ hasText: 'We look at your proposal' })).toBeFocused();
    expect(sent.at(-1)).toMatchObject({ eventId: 'e-2026-12-09', prize: 'A book', budgetChf: 40 });
  });
});

test.describe('invoices, long values and documents', () => {
  const block = (page: Page) => page.getByRole('region', { name: 'Your card details and invoices' });

  test('0, 1 and 30 invoices: the latest with its download, the rest and the details folded', async ({ page }) => {
    for (const n of [0, 1, 30]) {
      await page.goto('about:blank');
      await openAccount(page, { invoices: { ok: true, invoices: invoices(n), more: false } });
      await expect(block(page)).toContainText(n ? `Invoice MW-${String(n).padStart(4, '0')}` : 'No invoices yet.');
      await expect(
        block(page)
          .getByRole('button', { name: /^Download/ })
          .filter({ visible: true }),
      ).toHaveCount(Math.min(n, 1));
      await expect(block(page)).toContainText('No VAT is charged.');
      await expect(block(page).getByText(/^Show all invoices/)).toHaveCount(n > 1 ? 1 : 0);
    }
    await expect(block(page).getByText('Raffle add-on: Mechanical keyboard').first()).toBeHidden();
    const all = block(page).locator('summary').filter({ hasText: 'Show all invoices (30)' });
    await all.focus();
    await page.keyboard.press('Enter');
    await expect(all).toBeFocused();
    await expect(
      block(page)
        .getByRole('button', { name: /^Download/ })
        .filter({ visible: true }),
    ).toHaveCount(30);
    await expect(block(page).getByText('Partly refunded')).toBeVisible();
    const detail = block(page).locator('summary').filter({ hasText: 'Details of Invoice MW-0028' });
    await detail.press('Enter');
    await expect(detail).toBeFocused();
    const list = block(page).getByRole('list', { name: 'Details of Invoice MW-0028' });
    await expect(list.getByRole('listitem').filter({ visible: true })).toHaveText([/Raffle add-on/, 'CHF 413.80 refunded, all of it.', 'Credit note MW-CN-0001.']);
    expect(await axe(page)).toEqual([]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  test('a long address, name and website are small and regular, with their line breaks', async ({ page }) => {
    const long = 'A very long company name that nobody would want to read in bold letters AG';
    const website = `https://widgets.example/${'a-long-path-'.repeat(12)}`;
    await openAccount(page, { me: account({ companyName: long, website }) });
    for (const [region, term] of [
      ['Company and billing details', 'Billing address'],
      ['Company and billing details', 'Website'],
      ['Overview', 'Company'],
    ] as const) {
      const value = page
        .getByRole('region', { name: region })
        .locator('dl > div')
        .filter({ has: page.getByText(term, { exact: true }) })
        .locator('dd');
      expect(await value.evaluate((e) => [getComputedStyle(e).fontSize, getComputedStyle(e).fontWeight])).toEqual(['16px', '400']);
    }
    expect(await page.getByText('Accounts Payable').evaluate((e) => (e as HTMLElement).innerText.split('\n').length)).toBe(6);
    for (const width of [360, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    }
  });

  test('a 200 character file name stays on one line with its extension, and is whole for assistive tech', async ({ page }) => {
    expect(LONG_FILE).toHaveLength(200);
    await openAccount(page);
    const row = page.getByRole('list', { name: 'Contracts' }).getByRole('listitem');
    for (const width of [360, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const name = row.getByTitle(LONG_FILE);
      await name.scrollIntoViewIfNeeded();
      expect((await name.boundingBox())!.height).toBeLessThanOrEqual(26);
      await expect(name.locator('[aria-hidden]').last()).toHaveText(/-v2\.pdf$/);
      await expect(name.locator('[aria-hidden]').last()).toBeInViewport({ ratio: 1 });
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    }
    await expect(row.getByRole('link', { name: `Download contract ${LONG_FILE}` })).toBeVisible();
  });
});

/** Labels of visible buttons (and links and summaries that look like one) whose words are on more than one line. */
const wrapped = (page: Page) =>
  page.evaluate(() => {
    const lines = (el: Element) => {
      const tops: number[] = [];
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (n.parentElement!.closest('.sr-only, [role="menu"]') || !n.textContent!.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const r of range.getClientRects()) if (r.width && !tops.some((t) => Math.abs(t - r.top) < 8)) tops.push(r.top);
      }
      return tops.length;
    };
    const wide = (el: Element) => el.scrollWidth > el.clientWidth + 1;
    return [...document.querySelectorAll('main button, main summary, main a.rounded-pill')]
      .filter((el) => el.checkVisibility())
      .filter((el) => lines(el) > 1 || wide(el))
      .map((el) => `${window.innerWidth}: ${el.textContent!.trim()}`);
  });
const WIDTHS = [360, 390, 768, 1024, 1440];
async function oneLine(page: Page) {
  const before = page.viewportSize()!;
  const bad: string[] = [];
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    bad.push(...(await wrapped(page)));
    if ((await overflow(page)) > 0) bad.push(`${width}: the page scrolls sideways`);
  }
  await page.setViewportSize(before);
  return bad;
}

test.describe('no button wraps, at 360, 390, 768, 1024 and 1440', () => {
  test.beforeEach(({ isMobile: _ }, info) => test.skip(info.project.name !== 'desktop', 'sets its own widths'));
  const open = async (page: Page, ...labels: string[]) => {
    for (const l of labels) await page.locator('main button, main summary, main a').filter({ hasText: l, visible: true }).first().click();
  };
  const BIG = { id: 'q', base: 'CHF 10’000.00', surcharge: 'CHF 325.30', total: 'CHF 10’325.30' };
  const busy = {
    ...BUSY,
    raffles: raffles([
      raffle('big', '2026-12-09', { accepted: true }, { quote: BIG }),
      raffle('link', '2026-12-09', { accepted: true }, { payUrl: null }),
      raffle('offer', '2027-01-13'),
      raffle('prop', '2027-01-13', { stage: 'proposed', termsVersion: null }),
      raffle(
        'shared',
        '2026-12-09',
        { accepted: true, funding: 'paid', stage: 'drawn' },
        {
          entries: 3,
          shares: [{ id: 'sh', expiresAt: '2026-12-20T10:00:00Z', count: 3 }],
          deletionTasks: [{ shareId: 'sh', entryId: 'en_1', consentId: 'c_1', acknowledged: false }],
        },
      ),
    ]),
  };
  const quote = { id: 'q', purpose: 'Community Friend for 12 meetups', plan: null, interval: null, per: null, feeChoice: 'pass_through', ...BIG };
  const transfer = { paymentMode: 'manual', paymentLabel: 'By bank transfer to ZurichJS', hasStripeCustomer: false, hasSubscription: false };

  for (const [name, api, search, opened] of [
    [
      'busy, everything open',
      busy,
      '',
      ['Change your plan', 'Show all invoices', 'Edit details', 'Propose for another meetup', 'Show past meetups', 'End sponsorship', 'Replace your logo'],
    ],
    ['signing in full', { me: account({ hasContract: false }, { signedCurrent: false, signer: null }) }, '', ['Change your plan', 'End sponsorship']],
    ['signing with another name', { me: account({ hasContract: false }) }, '?change=end', ['Sign with another name']],
    ['a change to confirm', { me: account({ hasContract: false }, { pendingChangeUnknown: true }) }, '?change=builder-yearly', []],
    ['a scheduled change', { me: account({}, { pendingChange: { tier: 'builder', cycle: 'yearly', from: '2027-11-02' } }) }, '', []],
    ['to set up', { me: account({ ...PENDING, hasContract: false }, { signedCurrent: false, signer: null }) }, '', []],
    ['to set up, signed', { me: account({ ...PENDING, hasContract: false }) }, '', ['Sign with another name']],
    ['to pay by link', { me: account({ ...PENDING, ...ONCE }, { offer: { quote, payUrl: 'https://pay.example/1', preparing: false } }) }, '', []],
    ['one-time', { ...BUSY, me: account(ONCE) }, '', []],
    ['by transfer, adding a card', { me: account({ ...transfer, hasContract: false }, { signedCurrent: false, signer: null }) }, '', ['Add a card']],
    ['overdue', { me: account({ status: 'past_due' }) }, '', []],
    ['ending', { me: account({ status: 'ending', endsAt: '2027-11-02', lastDay: '2027-11-01' }) }, '', []],
    ['ended', { me: account({ status: 'ended', endedReason: 'cancelled', lastDay: '2026-11-01' }) }, '', ['Sponsor again']],
    ['a fee to confirm', { me: account({}, { fees: { inForce: null, toConfirm: { ...quote, interval: 'year', per: 'a year' } } }) }, '', []],
    ['everything failing', { coverage: failed('No meetups.'), raffles: failed('No raffles.'), invoices: failed('No invoices.'), card: failed('No card.') }, '', []],
    ['waiting for the payment', { me: account(PENDING) }, '?checkout=done', []],
    ['invited by a colleague', { me: { ...account(), sponsor: null, invitation: { company: 'Muster Widgets AG', tierName: 'Community Friend' } } }, '', []],
    ['no sponsorship', { me: { ...account(), sponsor: null } }, '', []],
    ['signed out', { me: { status: 401, json: { ok: false } } }, '', []],
    ['not loaded', { me: failed('Try later.') }, '', []],
  ] as [string, object, string, string[]][])
    test(name, async ({ page }) => {
      await openAccount(page, api, search);
      await expect(page.locator('[data-status]')).toBeVisible();
      await page.waitForTimeout(200);
      await open(page, ...opened);
      expect(await oneLine(page)).toEqual([]);
    });

  test('while something is sent', async ({ page }) => {
    await openAccount(page, busy);
    // Writes never answer: every button keeps the label it has while it waits.
    await page.route('**/api/sponsorship/**', (r) => (r.request().method() === 'POST' || /\/(share|in_\d+)/.test(r.request().url()) ? undefined : r.fallback()));
    await section(page).getByRole('checkbox').first().check();
    await open(
      page,
      'Accept the offer',
      'Get the payment link',
      'Confirm it is done',
      'See the contacts',
      'Change your card',
      'Download',
      'Edit details',
      'Save details',
      'Propose for another meetup',
    );
    await expect(page.getByRole('button', { name: /^Accepting…/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Preparing…/ }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Saving…' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Opening Stripe…' })).toBeVisible();
    expect(await oneLine(page)).toEqual([]);
  });
});

test('the keyboard goes through the meetups in reading order', async ({ page }) => {
  await openAccount(page, BUSY);
  await expect(raffleItem(page, 'topay')).toBeVisible();
  await page.getByRole('heading', { name: 'Meetups and raffles' }).focus();
  const names: string[] = [];
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press('Tab');
    names.push(await page.evaluate(() => document.activeElement!.textContent!.trim() || document.activeElement!.getAttribute('type')!));
  }
  expect(names).toEqual([
    'View event ZurichJS Meetup December',
    'Pay CHF 800.00 by card for 2 × Conference ticket',
    'Propose a raffle for ZurichJS Meetup December',
    'View event ZurichJS Meetup January',
    'checkbox',
    'raffle terms',
    'Withdraw Noise-cancelling headphones',
  ]);
});
