import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/**
 * The board's partners (/admin/partners, PartnersAdmin.tsx). The static server has no API: it is mocked
 * here in the shapes the real routes answer (apps/web/src/pages/api/membership/admin/partners).
 */
const API = '/api/membership/admin/partners';
type Body = Record<string, unknown>;

const partner = (over: Body = {}) => ({
  id: 'getyourguide',
  name: 'GetYourGuide',
  url: 'https://www.getyourguide.com/',
  kinds: ['venue'],
  tier: null,
  current: true,
  delisted: false,
  description: null,
  blurb: null,
  allowReferrer: false,
  logoBackground: null,
  logoKnockout: false,
  venueNames: ['GetYourGuide'],
  supportedEvents: [],
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  logos: { colour: null, mono: null },
  ...over,
});
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 100"><path d="M0 0h300v100H0z"/></svg>';
const LOGO = { id: 'l-1', filename: 'acme.svg', bytes: 900, src: '/api/partner-logo/l-1.svg' };

/** The admin area signed in, over an in-memory list. Answers what was sent to the API. */
async function mock(page: Page, { partners = [partner()] as Body[], sponsorships = [] as Body[], meetups = true } = {}) {
  const sent: { path: string; body: Body }[] = [];
  const fail = { next: false };
  await page.route('**/api/membership/admin/session', (r) => r.fulfill({ json: { ok: true, signedIn: true } }));
  await page.route('**/api/partner-logo/*', (r) => r.fulfill({ contentType: 'image/svg+xml', body: SVG }));
  await page.route('**/api/membership/admin/meetups', (r) =>
    meetups
      ? r.fulfill({
          json: {
            ok: true,
            meetups: [
              { slug: 'nov', title: 'November meetup', date: '2026-11-12', location: 'Acme Labs, Zürich' },
              { slug: 'sep', title: 'September meetup', date: '2026-09-10', location: 'GetYourGuide' },
            ],
          },
        })
      : r.fulfill({ status: 502, json: { ok: false, error: 'Sanity did not answer.' } }),
  );
  await page.route(new RegExp(`${API}(/|$)`), async (r) => {
    const req = r.request();
    const [id, part] = new URL(req.url()).pathname.slice(API.length + 1).split('/');
    const found = partners.find((p) => p.id === id);
    if (req.method() === 'GET') return r.fulfill({ json: id ? { ok: true, partner: found, sponsorships } : { ok: true, partners } });
    if (fail.next) {
      fail.next = false;
      return r.fulfill({ status: 500, json: { ok: false, error: 'Could not save the partner. Try again.' } });
    }
    if (part === 'logos') {
      found!.logos = { colour: LOGO, mono: null };
      return r.fulfill({ json: { ok: true, partner: found } });
    }
    const body = req.postDataJSON() as Body;
    sent.push({ path: req.url(), body });
    if (found) Object.assign(found, body);
    else partners.push(partner({ url: null, venueNames: [], current: false, ...body, id: 'acme-labs' }));
    return r.fulfill({ json: { ok: true, partner: found ?? partners.at(-1) } });
  });
  return { sent, fail };
}

const axe = async (page: Page) => {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const option = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true }).or(page.getByRole('radio', { name, exact: true }));
const setup = (page: Page) => page.getByRole('region', { name: 'Setup' });

test('a partner from nothing to ready: four answers, then one step at a time', async ({ page }) => {
  const { sent } = await mock(page);
  await page.goto('/admin/partners?add=1');
  await page.getByRole('button', { name: 'Add partner' }).click();
  await expect(page.getByText('Add the name.')).toBeVisible();
  await expect(page.getByLabel('Name', { exact: true })).toBeFocused();
  await page.getByLabel('Name', { exact: true }).fill('Acme Labs');
  await page.getByRole('button', { name: 'Add partner' }).click();
  await expect(page.getByText('Choose at least one.')).toBeVisible();
  await expect(option(page, 'Sponsor')).toBeFocused();
  await option(page, 'Host').check();
  await page.getByRole('button', { name: 'Add partner' }).click();
  await expect(page.getByText('Choose how they are shown.')).toBeVisible();
  await expect(option(page, 'Current supporter')).toBeFocused();
  await option(page, 'Current supporter').check();
  expect(await axe(page)).toEqual([]);
  // Two quick clicks add one partner.
  await page.getByRole('button', { name: 'Add partner' }).dblclick();
  await expect(page.getByRole('heading', { name: 'Acme Labs' })).toBeFocused();
  expect(sent).toHaveLength(1);
  expect(sent[0]!.body).toEqual({ name: 'Acme Labs', url: '', kinds: ['venue'], current: true, delisted: false, venueNames: ['Acme Labs'] });

  await expect(setup(page)).toContainText('2 of 4 still to do.');
  await expect(setup(page)).toContainText('No colour logo yet. The site shows their name instead.');
  await expect(setup(page)).toContainText('Shown as a current supporter.');
  await expect(setup(page)).toContainText('Host of: November meetup.');
  await setup(page).getByRole('button', { name: 'Upload the logo' }).click();
  await expect(page.locator('input[type="file"]').first()).toBeFocused();
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name: 'acme.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(SVG) });
  await expect(setup(page)).toContainText('1 of 4 still to do.');
  await setup(page).getByRole('button', { name: 'Add the website' }).click();
  await expect(page.getByLabel('Website (optional)')).toBeFocused();
  await page.getByLabel('Website (optional)').fill('acme.example');
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(setup(page)).toContainText('All done. The site shows them after a few minutes.');
  // The save did not undo the logo.
  await expect(page.getByRole('img', { name: 'Colour logo of Acme Labs' })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  expect(await fits(page)).toBe(true);
});

test('a name that is there already opens that partner instead of adding a second one', async ({ page }) => {
  const { sent } = await mock(page);
  await page.goto('/admin/partners?add=1');
  await page.getByLabel('Name', { exact: true }).fill('get-your-guide AG');
  await expect(page.getByText('GetYourGuide is already a partner.')).toBeVisible();
  await page.getByRole('button', { name: 'Add partner' }).click();
  await expect(page.getByText('GetYourGuide is already a partner. Open it instead.')).toBeVisible();
  await expect(page.getByLabel('Name', { exact: true })).toBeFocused();
  expect(await axe(page)).toEqual([]);
  await page.getByRole('link', { name: 'Open GetYourGuide' }).click();
  await expect(page.getByRole('heading', { name: 'GetYourGuide' })).toBeFocused();
  expect(sent).toEqual([]);
});

test('host names show the meetups they match as they are typed, and who is the host already', async ({ page }) => {
  const { sent } = await mock(page, { partners: [partner(), partner({ id: 'acme-labs', name: 'Acme Labs', kinds: ['community'], venueNames: [] })] });
  await page.goto('/admin/partners?id=acme-labs');
  await option(page, 'Host').check();
  const name = page.getByLabel('Their name in meetup locations');
  await expect(name).toHaveValue('Acme Labs');
  await expect(page.getByText('Host of: November meetup.')).toBeVisible();
  await name.fill('Acme Tower');
  await expect(page.getByText('No meetup has this name in its location yet.')).toBeVisible();
  await name.fill('GetYourGuide');
  await expect(page.getByText('GetYourGuide is already the host of September meetup.')).toBeVisible();
  await name.fill('Acme Tower');
  await page.locator('summary', { hasText: 'More details' }).click();
  await page.getByRole('button', { name: 'Add a spelling' }).click();
  await expect(page.getByLabel('Spelling 1')).toBeFocused();
  await page.getByLabel('Spelling 1').fill('Acme Labs');
  await page.getByRole('button', { name: 'Add a spelling' }).click();
  await expect(page.getByText('Host of: November meetup.')).toBeVisible();
  await page.getByRole('button', { name: 'Remove spelling 2' }).click();
  await expect(page.getByRole('button', { name: 'Add a spelling' })).toBeFocused();
  expect(await axe(page)).toEqual([]);
  expect(await fits(page)).toBe(true);
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByText('Saved. The site shows it after a few minutes.')).toBeVisible();
  expect(sent[0]!.body.venueNames).toEqual(['Acme Tower', 'Acme Labs']);
});

test('how they are shown is one choice, and a running sponsorship makes it', async ({ page }) => {
  const acme = partner({ id: 'acme', name: 'Acme', kinds: ['sponsor'], tier: 'builder' });
  const { sent } = await mock(page, { partners: [acme] });
  await page.goto('/admin/partners?id=acme');
  await expect(page.getByLabel('Sponsorship tier (optional)')).toHaveValue('builder');
  await option(page, 'Hidden').check();
  await expect(page.getByText('They are only named on past meetups they hosted.')).toBeVisible();
  await expect(page.getByText('Saving removes their Community Builder tier.')).toBeVisible();
  await option(page, 'Current supporter').check();
  await expect(page.getByText('Saving removes their')).toHaveCount(0);
  await option(page, 'Hidden').check();
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(setup(page)).toContainText('This partner is hidden. There is nothing to set up.');
  expect(sent[0]!.body).toMatchObject({ current: false, delisted: true, tier: null });

  await page.unrouteAll();
  const running = await mock(page, {
    partners: [partner({ id: 'acme', name: 'Acme', kinds: ['sponsor'], current: false })],
    sponsorships: [{ id: 's-1', companyName: 'Acme GmbH', status: 'active', tierName: 'Builder' }],
  });
  await page.goto('/admin/partners?id=acme');
  await expect(page.getByText('They are a current supporter while their sponsorship runs.')).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page.getByLabel('Sponsorship tier (optional)')).toHaveCount(0);
  await page.getByRole('button', { name: 'Hide them instead' }).click();
  await page.getByRole('button', { name: 'Show them again' }).click();
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByText('Saved. The site shows it after a few minutes.')).toBeVisible();
  for (const key of ['current', 'delisted', 'tier']) expect(running.sent[0]!.body).not.toHaveProperty(key);
  await page.getByRole('button', { name: 'Hide them instead' }).click();
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(setup(page)).toContainText('This partner is hidden.');
  expect(running.sent[1]!.body).toMatchObject({ current: false, delisted: true });
});

test('an invited sponsor has nothing to choose before the sponsorship starts', async ({ page }) => {
  const { sent } = await mock(page, {
    partners: [partner({ id: 'acme', name: 'Acme', kinds: [], url: null, current: false, venueNames: [] })],
    sponsorships: [{ id: 's-1', companyName: 'Acme GmbH', status: 'pending', tierName: 'Builder' }],
  });
  await page.goto('/admin/partners?id=acme');
  await expect(setup(page)).toContainText('Shown as a sponsor once their sponsorship starts.');
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await page.getByLabel('Website (optional)').fill('acme.example');
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByText('Saved. The site shows it after a few minutes.')).toBeVisible();
  for (const key of ['kinds', 'current', 'delisted', 'tier']) expect(sent[0]!.body).not.toHaveProperty(key);
});

test('a failed save keeps what was typed, and leaving without saving asks first', async ({ page }) => {
  const { sent, fail } = await mock(page);
  await page.goto('/admin/partners');
  await page.getByRole('link', { name: 'GetYourGuide' }).click();
  const asked: string[] = [];
  let leave = false;
  page.on('dialog', (d) => {
    asked.push(d.type());
    void (leave ? d.accept() : d.dismiss());
  });
  await page.getByLabel('Website (optional)').fill('gyg.example');
  fail.next = true;
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByRole('alert')).toContainText('Could not save the partner. Try again.');
  await expect(page.getByLabel('Website (optional)')).toHaveValue('gyg.example');

  await page.getByRole('link', { name: 'All partners' }).click();
  await expect(page.getByRole('heading', { name: 'GetYourGuide' })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/id=getyourguide/);
  await expect(page.getByLabel('Website (optional)')).toHaveValue('gyg.example');
  await page.getByRole('link', { name: 'Sponsors', exact: true }).click();
  await expect.poll(() => asked).toEqual(['confirm', 'confirm', 'beforeunload']);
  await expect(page.getByLabel('Website (optional)')).toHaveValue('gyg.example');

  await page.getByRole('button', { name: 'Save details' }).dblclick();
  await expect(page.getByText('Saved. The site shows it after a few minutes.')).toBeVisible();
  expect(sent).toHaveLength(1);
  await page.getByRole('link', { name: 'All partners' }).click();
  await expect(page.getByRole('heading', { name: 'Partners', exact: true })).toBeFocused();
  expect(asked).toHaveLength(3);

  leave = true;
  await page.getByRole('link', { name: 'GetYourGuide' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Changed');
  await page.getByRole('link', { name: 'All partners' }).click();
  await expect(page.getByRole('heading', { name: 'Partners', exact: true })).toBeFocused();
});

test('a details save while a logo uploads keeps both', async ({ page }) => {
  await mock(page);
  let answer = () => {};
  await page.route(`**${API}/getyourguide/logos/colour`, async (r) => {
    await new Promise<void>((done) => (answer = done));
    await r.fallback();
  });
  await page.goto('/admin/partners?id=getyourguide');
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name: 'g.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(SVG) });
  await page.getByLabel('Name', { exact: true }).fill('GetYourGuide Zürich');
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByRole('heading', { name: 'GetYourGuide Zürich' })).toBeVisible();
  answer();
  await expect(page.getByRole('img', { name: 'Colour logo of GetYourGuide Zürich' })).toBeVisible();
});

test('the hover colour is one picker, and one button removes it', async ({ page }) => {
  const { sent } = await mock(page, { partners: [partner({ logos: { colour: LOGO, mono: null } })] });
  await page.goto('/admin/partners?id=getyourguide');
  await page.getByRole('button', { name: 'Add a hover colour' }).click();
  const picker = page.locator('input[type="color"]');
  await expect(picker).toBeFocused();
  await expect(page.getByText('Hover colour: #000000')).toBeVisible();
  await picker.fill('#635bff');
  await expect(page.getByText('Hover colour: #635bff')).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.getByRole('button', { name: 'Save hover colour' }).click();
  await expect(page.getByText('Hover colour saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Remove hover colour' }).click();
  await expect(page.getByText('No hover colour.')).toBeVisible();
  expect(sent.map((s) => s.body)).toEqual([{ logoBackground: '#635bff' }, { logoBackground: null }]);
});

test('without the meetups the host name can still be saved, and setup does not claim it is done', async ({ page }) => {
  await mock(page, { meetups: false });
  await page.goto('/admin/partners?id=getyourguide');
  await expect(page.getByText('The meetups did not load, so we cannot check this name. You can still save.')).toBeVisible();
  await expect(setup(page)).toContainText('The meetups did not load, so the host name is not checked.');
});

test('a partner is added with the keyboard alone', async ({ page }) => {
  const { sent } = await mock(page);
  await page.goto('/admin/partners?add=1');
  await page.getByLabel('Name', { exact: true }).focus();
  await page.keyboard.type('Keys');
  await page.keyboard.press('Tab');
  await page.keyboard.type('keys.example');
  await page.keyboard.press('Tab');
  await expect(option(page, 'Sponsor')).toBeFocused();
  await page.keyboard.press('Space');
  for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowDown');
  await expect(option(page, 'Past supporter')).toBeChecked();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Keys' })).toBeFocused();
  expect(sent[0]!.body).toMatchObject({ name: 'Keys', kinds: ['sponsor'], current: false, delisted: false });
});
