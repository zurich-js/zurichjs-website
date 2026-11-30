import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { groupPartners, type Partner } from '../packages/events/src/index.ts';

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
  locked: false,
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
  /** The next write fails, is saved without an answer, or meets a session that ended. */
  const fail = { next: false, drop: false, expired: false };
  const groups = () => {
    const { sponsorsByTier: _tiers, ...lists } = groupPartners(partners as unknown as Partner[]);
    const all = { ...lists, hidden: partners.filter((p) => p.delisted), notSetUp: [] };
    return Object.entries(all).map(([key, members]) => ({ key, members }));
  };
  await page.route('**/api/membership/admin/session', (r) => r.fulfill({ json: { ok: true, signedIn: true } }));
  await page.route('**/api/partner-logo/*', (r) => r.fulfill({ contentType: 'image/svg+xml', body: SVG }));
  await page.route('**/api/membership/admin/meetups', (r) =>
    meetups
      ? r.fulfill({
          json: {
            ok: true,
            meetups: [
              { slug: 'nov', title: 'November meetup', date: '2026-11-12', location: 'Acme Labs, Zürich', ownHosts: false, ownSupporters: false },
              { slug: 'sep', title: 'September meetup', date: '2026-09-10', location: 'GetYourGuide', ownHosts: false, ownSupporters: false },
              { slug: 'aug', title: 'August meetup', date: '2026-08-13', location: 'Acme Labs', ownHosts: true, ownSupporters: true },
            ],
          },
        })
      : r.fulfill({ status: 502, json: { ok: false, error: 'Sanity did not answer.' } }),
  );
  await page.route(new RegExp(`${API}(/|$)`), async (r) => {
    const req = r.request();
    const [id, part] = new URL(req.url()).pathname.slice(API.length + 1).split('/');
    const found = partners.find((p) => p.id === id);
    if (req.method() === 'GET') return r.fulfill({ json: id ? { ok: true, partner: found, sponsorships } : { ok: true, partners, groups: groups(), open: {} } });
    if (fail.expired) return r.fulfill({ status: 401, json: { ok: false, error: 'Sign in to the admin area.' } });
    if (fail.next) {
      fail.next = false;
      return r.fulfill({ status: 500, json: { ok: false, error: 'Could not save the partner. Try again.' } });
    }
    if (part === 'logos' && !req.postData()?.includes('<svg')) return r.fulfill({ status: 400, json: { ok: false, error: 'Upload the logo as SVG, PNG or WebP.', field: 'file' } });
    if (part === 'logos') {
      found!.logos = { colour: LOGO, mono: null };
      return r.fulfill({ json: { ok: true, partner: found } });
    }
    const body = req.postDataJSON() as Body;
    sent.push({ path: req.url(), body });
    const same = !found && partners.find((p) => p.name === body.name);
    if (same) return r.fulfill({ status: 409, json: { ok: false, error: 'There already.', field: 'name', partner: { id: same.id, name: same.name }, same: true } });
    if (found && body.updatedAt !== found.updatedAt)
      return r.fulfill({ status: 409, json: { ok: false, error: 'Someone else changed this partner. Reload to see it.', stale: true } });
    if (found) Object.assign(found, body, { updatedAt: new Date(Date.parse(found.updatedAt as string) + 1).toISOString() });
    else partners.push(partner({ url: null, venueNames: [], current: false, ...body, id: 'acme-labs' }));
    if (fail.drop) {
      fail.drop = false;
      return r.abort('connectionreset');
    }
    return r.fulfill({ json: { ok: true, partner: found ?? partners.at(-1) } });
  });
  await page.route('**/api/membership/admin/login', (r) => {
    fail.expired = false;
    return r.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/membership/admin/logout', (r) => r.fulfill({ json: { ok: true } }));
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
  const acme = partner({ id: 'acme', name: 'Acme', kinds: ['community'] });
  const { sent } = await mock(page, { partners: [acme] });
  await page.goto('/admin/partners?id=acme');
  await option(page, 'Hidden').check();
  await expect(page.getByText('They are only named on past meetups they hosted.')).toBeVisible();
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(setup(page)).toContainText('This partner is hidden. There is nothing to set up.');
  expect(sent[0]!.body).toMatchObject({ current: false, delisted: true });

  await page.unrouteAll();
  const running = await mock(page, {
    partners: [partner({ id: 'acme', name: 'Acme', kinds: ['sponsor'], current: false })],
    sponsorships: [{ id: 's-1', companyName: 'Acme GmbH', status: 'active', tierName: 'Builder', ran: true }],
  });
  await page.goto('/admin/partners?id=acme');
  await expect(page.getByText('They are a current supporter while their sponsorship runs.')).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Add their sponsorship' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Hide them instead' }).click();
  await page.getByRole('button', { name: 'Show them again' }).click();
  await page.getByLabel('Website (optional)').fill('acme.example');
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByText('Saved. The site shows it after a few minutes.')).toBeVisible();
  expect(Object.keys(running.sent[0]!.body)).toEqual(['url', 'updatedAt']);
  await page.getByRole('button', { name: 'Hide them instead' }).click();
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(setup(page)).toContainText('This partner is hidden.');
  expect(running.sent[1]!.body).toMatchObject({ current: false, delisted: true });
});

test('an invited sponsor has nothing to choose before the sponsorship starts', async ({ page }) => {
  const { sent } = await mock(page, {
    partners: [partner({ id: 'acme', name: 'Acme', kinds: [], url: null, current: false, venueNames: [] })],
    sponsorships: [{ id: 's-1', companyName: 'Acme GmbH', status: 'pending', tierName: 'Builder', ran: false }],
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
  await expect.poll(() => asked).toEqual(['confirm', 'confirm', 'confirm']);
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

test('the hover colour is saved with the rest, so leaving or saving one never loses the other', async ({ page }) => {
  const { sent } = await mock(page, { partners: [partner({ logos: { colour: LOGO, mono: null } })] });
  await page.goto('/admin/partners?id=getyourguide');
  await expect(page.getByRole('button', { name: /^Save/ })).toHaveCount(1);
  await page.getByRole('button', { name: 'Add a hover colour' }).click();
  const picker = page.locator('input[type="color"]');
  await expect(picker).toBeFocused();
  await expect(page.getByText('Hover colour: #000000')).toBeVisible();
  await picker.fill('#635bff');
  await expect(page.getByText('You have changes that are not saved.')).toBeVisible();
  await page.getByLabel('Website (optional)').fill('gyg.example');
  expect(await axe(page)).toEqual([]);
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByText('Saved. The site shows it after a few minutes.')).toBeVisible();
  await expect(page.getByText('You have changes that are not saved.')).toHaveCount(0);
  await page.getByRole('button', { name: 'Remove hover colour' }).click();
  await expect(page.getByText('No hover colour.')).toBeVisible();
  await expect(page.getByText('You have changes that are not saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect.poll(() => sent.map(({ body: { updatedAt: _seen, ...changes } }) => changes)).toEqual([{ url: 'gyg.example', logoBackground: '#635bff' }, { logoBackground: '' }]);
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByText('There is nothing to save.')).toBeVisible();
  expect(sent).toHaveLength(2);
});

test('a refused logo says why, and the next file can be chosen at once', async ({ page }) => {
  await mock(page);
  await page.goto('/admin/partners?id=getyourguide');
  const input = page.locator('input[type="file"]').first();
  await input.focus();
  await input.setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff]) });
  const error = page.getByText('Upload the logo as SVG, PNG or WebP.');
  await expect(error).toBeVisible();
  // Announced: in a live region that was there before.
  await expect(page.locator('[aria-live]').filter({ has: error })).toHaveCount(1);
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(input).toBeFocused();
  expect(await axe(page)).toEqual([]);
  await input.setInputFiles({ name: 'g.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(SVG) });
  await expect(page.getByRole('img', { name: 'Colour logo of GetYourGuide' })).toBeVisible();
  await expect(error).toHaveCount(0);
});

test('two tabs: only what changed is sent, a save of an old partner is refused, and Reload brings both together', async ({ page, context }) => {
  const partners = [partner()];
  const { sent } = await mock(page, { partners });
  const other = await context.newPage();
  await mock(other, { partners });
  await page.goto('/admin/partners?id=getyourguide');
  await other.goto('/admin/partners?id=getyourguide');
  await option(other, 'Hidden').check();
  await other.getByRole('button', { name: 'Save details' }).click();
  await expect(setup(other)).toContainText('This partner is hidden.');

  await page.getByLabel('Website (optional)').fill('gyg.example');
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByRole('alert')).toContainText('Someone else changed this partner. Reload to see it.');
  await expect(page.getByLabel('Website (optional)')).toHaveValue('gyg.example');
  expect(partners[0]).toMatchObject({ delisted: true, url: 'https://www.getyourguide.com/' });
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(option(page, 'Hidden')).toBeChecked();
  await expect(page.getByLabel('Website (optional)')).toHaveValue('gyg.example');
  await expect(page.getByText('This is the latest. Save to add your changes.')).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByText('Saved. The site shows it after a few minutes.')).toBeVisible();
  expect(Object.keys(sent.at(-1)!.body)).toEqual(['url', 'updatedAt']);
  expect(partners[0]).toMatchObject({ delisted: true, url: 'gyg.example' });

  // The same field in both: said before it is replaced.
  await other.getByLabel('Website (optional)').fill('theirs.example');
  await other.getByRole('button', { name: 'Save details' }).click();
  await other.getByRole('button', { name: 'Reload' }).click();
  await expect(other.getByText('You both changed the website. Saving replaces theirs.')).toBeVisible();
});

test('a dropped answer on Add, then Add again: one partner, and it opens', async ({ page }) => {
  const { fail } = await mock(page, { partners: [partner()] });
  await page.goto('/admin/partners?add=1');
  await page.getByLabel('Name', { exact: true }).fill('Acme Labs');
  await option(page, 'Community').check();
  await option(page, 'Past supporter').check();
  fail.drop = true;
  await page.getByRole('button', { name: 'Add partner' }).click();
  await expect(page.getByRole('alert')).toHaveText('We don’t know if this worked. Try again: nobody is added twice.');
  await page.getByRole('button', { name: 'Add partner' }).click();
  await expect(page.getByRole('heading', { name: 'Acme Labs' })).toBeFocused();
  await expect(page.getByText('Acme Labs is added.')).toBeVisible();
  await page.goto('/admin/partners');
  await expect(page.getByRole('link', { name: 'Acme Labs' })).toHaveCount(1);
});

test('a new partner’s answers survive a reload, going back and an expired session, and are forgotten when left', async ({ page }) => {
  const { fail, sent } = await mock(page, { partners: [partner()] });
  const name = page.getByLabel('Name', { exact: true });
  const filled = async () => {
    await expect(name).toHaveValue('Acme Labs');
    await expect(page.getByLabel('Website (optional)')).toHaveValue('acme.example');
    await expect(option(page, 'Community')).toBeChecked();
    await expect(option(page, 'Past supporter')).toBeChecked();
    await expect(page.getByText('We kept what you typed.')).toBeVisible();
  };
  await page.goto('/admin/partners');
  await page.getByRole('link', { name: 'Add a partner' }).click();
  await name.fill('Acme Labs');
  await page.getByLabel('Website (optional)').fill('acme.example');
  await option(page, 'Community').check();
  await option(page, 'Past supporter').check();
  await page.reload();
  await filled();
  expect(await axe(page)).toEqual([]);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Partners', exact: true })).toBeFocused();
  await page.goForward();
  await filled();
  fail.expired = true;
  await page.getByRole('button', { name: 'Add partner' }).click();
  await expect(page.getByText('Your session ended. Enter the admin password to go on.')).toBeVisible();
  await page.getByLabel('Password').fill('x');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await filled();

  // Not into another form.
  await page.goto('/admin/partners?id=getyourguide');
  await expect(name).toHaveValue('GetYourGuide');
  await expect(page.getByText('We kept what you typed.')).toHaveCount(0);
  await page.goto('/admin/partners?add=1');
  await filled();
  await page.getByRole('button', { name: 'Start again' }).click();
  await expect(name).toHaveValue('');
  await name.fill('Acme Labs');

  // Left on purpose, and signing out: asked first, then gone.
  const asked: boolean[] = [];
  page.on('dialog', (d) => void (asked.push(true), asked.length === 1 ? d.dismiss() : d.accept()));
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(name).toHaveValue('Acme Labs');
  await page.getByRole('link', { name: 'Cancel' }).click();
  await page.getByRole('link', { name: 'Add a partner' }).click();
  await expect(name).toHaveValue('');
  await name.fill('Acme Labs');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Password')).toBeVisible();
  expect(asked).toHaveLength(3);
  await page.reload();
  await expect(name).toHaveValue('');
  expect(sent).toEqual([]);
});

test('an edited partner keeps what was typed over a reload and an expired session', async ({ page }) => {
  const { fail } = await mock(page);
  await page.goto('/admin/partners?id=getyourguide');
  await page.getByLabel('Website (optional)').fill('gyg.example');
  await page.reload();
  await expect(page.getByLabel('Website (optional)')).toHaveValue('gyg.example');
  fail.expired = true;
  await page.getByRole('button', { name: 'Save details' }).click();
  await page.getByLabel('Password').fill('x');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByLabel('Website (optional)')).toHaveValue('gyg.example');
  await page.getByRole('button', { name: 'Start again' }).click();
  await expect(page.getByLabel('Website (optional)')).toHaveValue('https://www.getyourguide.com/');
});

test('meetups are browsed with the keyboard, added with a button, and one not added yet stops Save', async ({ page }) => {
  const { sent } = await mock(page, { partners: [partner({ kinds: ['sponsor'], supportedEvents: [{ event: 'aug', role: 'sponsor' }] })] });
  await page.goto('/admin/partners?id=getyourguide');
  await expect(page.getByText('This meetup has its own supporters in Sanity. It does not show this one.')).toBeVisible();
  const list = page.getByLabel('Add a meetup');
  await expect(list.locator('option')).toHaveText(['Choose a meetup', 'November meetup, 12th November 2026', 'September meetup, 10th September 2026']);
  await list.focus();
  await page.keyboard.type('Sep');
  await expect(list).toHaveValue('sep');
  await expect(page.getByLabel('Role at September meetup')).toHaveCount(0);
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByText('Add this meetup, or choose none.')).toBeVisible();
  await expect(list).toBeFocused();
  expect(sent).toEqual([]);
  expect(await axe(page)).toEqual([]);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Role at September meetup')).toBeFocused();
  await page.getByLabel('Role at September meetup').selectOption('food');
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect
    .poll(() => sent.at(-1)?.body.supportedEvents)
    .toEqual([
      { event: 'aug', role: 'sponsor' },
      { event: 'sep', role: 'food' },
    ]);
});

test('a withdrawn partner is hidden, with the reason, and cannot be shown again here', async ({ page }) => {
  await mock(page, { partners: [partner({ id: 'ginetta', name: 'Ginetta', current: false, delisted: true, locked: true })] });
  await page.goto('/admin/partners');
  await expect(page.getByRole('region', { name: 'Hidden' }).getByRole('link', { name: 'Ginetta' })).toBeVisible();
  await page.getByRole('link', { name: 'Ginetta' }).click();
  await expect(page.getByText('Hidden. ZurichJS stopped showing them, and only a developer can bring them back.')).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Show them again' })).toHaveCount(0);
});

test('the list is grouped as the site groups it', async ({ page }) => {
  await mock(page, {
    partners: [
      partner({ id: 'both', name: 'Both', kinds: ['sponsor', 'venue'], current: false }),
      partner({ id: 'conf', name: 'Conf', kinds: ['conference'] }),
      partner({ id: 'old', name: 'Old host', current: false }),
    ],
  });
  await page.goto('/admin/partners');
  const names = (group: string) => page.getByRole('region', { name: group, exact: true }).getByRole('link');
  await expect(names('Hosts, food and drinks')).toHaveText(['Both', 'Old host']);
  await expect(names('Conferences')).toHaveText(['Conf']);
  await expect(names('Past sponsors')).toHaveText(['Both']);
  await expect(page.getByRole('region', { name: 'Current sponsors' })).toHaveCount(0);
  expect(await axe(page)).toEqual([]);
});

test('before the list is set up, adding is off and says why', async ({ page }) => {
  await mock(page, { partners: [] });
  await page.goto('/admin/partners');
  const why = page.getByText('The partner list is not set up yet, so you cannot add a partner.');
  await expect(why).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add a partner' })).toBeDisabled();
  await page.goto('/admin/partners?add=1');
  await expect(why).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add partner' })).toHaveCount(0);
});

test('Enter in a field never adds a partner with answers missing', async ({ page }) => {
  const { sent } = await mock(page);
  await page.goto('/admin/partners?add=1');
  await page.getByLabel('Name', { exact: true }).fill('Acme Labs');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Choose at least one.')).toBeVisible();
  await option(page, 'Community').check();
  await page.getByLabel('Website (optional)').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Choose how they are shown.')).toBeVisible();
  expect(sent).toEqual([]);
});

test('only a sponsor: their sponsorship decides, with one button to add it and no tier or choice', async ({ page }) => {
  const stripe = { id: 'stripe', name: 'Stripe & Co', kinds: ['sponsor'], tier: 'builder', current: true };
  const add = page.getByRole('link', { name: 'Add their sponsorship' });
  const { sent } = await mock(page, { partners: [partner(stripe)] });
  await page.goto('/admin/partners?id=stripe');
  // Whatever the record says.
  await expect(page.getByText('They are a past sponsor until a sponsorship runs.')).toBeVisible();
  await expect(setup(page)).toContainText('Shown as a past supporter.');
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page.getByLabel(/tier/i)).toHaveCount(0);
  await expect(add).toHaveCount(1);
  await expect(add).toHaveAttribute('href', '/admin/sponsors?add=new&partner=stripe&company=Stripe+%26+Co');
  expect(await axe(page)).toEqual([]);
  expect(await fits(page)).toBe(true);
  await page.getByLabel('Website (optional)').fill('stripe.example');
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByText('Saved. The site shows it after a few minutes.')).toBeVisible();
  expect(Object.keys(sent[0]!.body)).toEqual(['url', 'updatedAt']);
  await page.getByRole('button', { name: 'Hide them instead' }).click();
  await expect(add).toHaveCount(0);
  await page.getByRole('button', { name: 'Show them again' }).click();

  // A role of their own brings the choice back, for that role.
  await option(page, 'Community').check();
  await expect(page.getByText('This is for their other roles: only a running sponsorship makes them a current sponsor.')).toBeVisible();
  await expect(add).toHaveCount(1);
  expect(await axe(page)).toEqual([]);

  for (const [status, text, offered] of [
    ['pending', 'They are a past sponsor until their sponsorship starts.', 0],
    ['ended', 'Their sponsorship has ended, so they are a past sponsor.', 1],
  ] as const) {
    await page.unrouteAll();
    await page.evaluate(() => sessionStorage.clear());
    await mock(page, { partners: [partner(stripe)], sponsorships: [{ id: 's-1', companyName: 'Stripe', status, tierName: 'Builder', ran: status === 'ended' }] });
    await page.goto('/admin/partners?id=stripe');
    await expect(page.getByText(text)).toBeVisible();
    await expect(add).toHaveCount(offered);
  }
});

test('a host whose sponsorship ended: what they are as a host stays the board’s choice', async ({ page }) => {
  const { sent } = await mock(page, {
    partners: [partner({ kinds: ['sponsor', 'venue'] })],
    sponsorships: [{ id: 's-1', companyName: 'GetYourGuide', status: 'ended', tierName: 'Builder', ran: true }],
  });
  await page.goto('/admin/partners?id=getyourguide');
  await expect(option(page, 'Current supporter')).toBeChecked();
  await expect(page.getByText('only a running sponsorship makes them a current sponsor')).toBeVisible();
  await option(page, 'Past supporter').check();
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect.poll(() => sent.at(-1)?.body).toMatchObject({ current: false, delisted: false });
  await expect(page.getByRole('link', { name: 'Add their sponsorship' })).toHaveCount(1);

  // The same for a host whose record does not say Sponsor.
  await page.unrouteAll();
  await mock(page, { sponsorships: [{ id: 's-1', companyName: 'GetYourGuide', status: 'ended', tierName: 'Builder', ran: true }] });
  await page.goto('/admin/partners?id=getyourguide');
  await expect(page.getByText('only a running sponsorship makes them a current sponsor')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add their sponsorship' })).toHaveCount(1);
});

test('adding a partner who is only a sponsor asks for no status, and sends none', async ({ page }) => {
  const { sent } = await mock(page);
  await page.goto('/admin/partners?add=1');
  await page.getByLabel('Name', { exact: true }).fill('Acme Labs');
  await option(page, 'Community').check();
  await option(page, 'Current supporter').check();
  await option(page, 'Community').uncheck();
  await option(page, 'Sponsor').check();
  await expect(page.getByText('They are a past sponsor until a sponsorship runs.')).toBeVisible();
  await expect(page.getByText('You add the logo and their sponsorship next.')).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
  expect(await axe(page)).toEqual([]);
  await page.getByRole('button', { name: 'Add partner' }).click();
  await expect(page.getByRole('heading', { name: 'Acme Labs' })).toBeFocused();
  expect(sent[0]!.body).toEqual({ name: 'Acme Labs', url: '', kinds: ['sponsor'] });
  await expect(page.getByRole('link', { name: 'Add their sponsorship' })).toBeVisible();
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
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowDown');
  await expect(option(page, 'Past supporter')).toBeChecked();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Keys' })).toBeFocused();
  expect(sent[0]!.body).toMatchObject({ name: 'Keys', kinds: ['venue'], current: false, delisted: false });
});
