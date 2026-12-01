/** PostHog: which pages load it, what it is told, and what it may send (apps/web/src/lib/analytics.ts). */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { analyticsAllowed } from '../apps/web/src/lib/analytics.ts';

const DIST = process.env.E2E_DIST ?? join(import.meta.dirname, '../apps/web/dist');
const pages = readdirSync(DIST, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.html'))
  .map((f) => ({ path: f === 'index.html' ? '/' : `/${f.replace(/(?:\/index)?\.html$/, '')}`, html: readFileSync(join(DIST, f), 'utf8') }));
const loads = (html: string) => html.includes('name="zurichjs-analytics"');

test('only the listed pages carry analytics, and none of them asks for or shows a visitor’s data', () => {
  expect(pages.length).toBeGreaterThan(40);
  for (const { path, html } of pages) {
    expect(loads(html), path).toBe(analyticsAllowed(path));
    if (!loads(html)) {
      expect(html, path).not.toMatch(/posthog\.com|posthog\b.*\binit\b/i);
      continue;
    }
    expect(html, path).not.toMatch(/<textarea|type="(?:email|tel|password|file)"|name="(?:email|name|phone|org|first|last|token)"|session_id/i);
    expect(html, path).not.toMatch(/name="robots" content="[^"]*noindex/);
  }
  const without = pages.filter((p) => !loads(p.html)).map((p) => p.path);
  for (const path of [
    '/404',
    '/admin',
    '/admin/memberships',
    '/admin/sponsors',
    '/membership/account',
    '/partners/account',
    '/raffle',
    '/raffle/manage',
    '/feedback',
    '/speakers/profile',
    '/speakers/anna-beispiel',
    '/donate/thanks',
    '/contact',
    '/cfp',
  ])
    expect(without).toContain(path);
  const listed = pages.filter((p) => loads(p.html)).map((p) => p.path);
  for (const path of ['/', '/events', '/events/2026-11-forms-types', '/speakers', '/waitlist/conf']) expect(listed).toContain(path);
});

/** The built page with a key, against a stand-in for PostHog's script that records what it is given. */
async function open(page: Page, path: string, before = '') {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await page.route('**/*posthog.com/**', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: 'window.posthog = { init: (key, options) => { window.__init = { key, options }; }, capture: () => {} };' }),
  );
  await page.route(
    (url) => url.pathname === path.split(/[?#]/)[0],
    async (route) => {
      if (route.request().resourceType() !== 'document') return route.fallback();
      const res = await route.fetch();
      await route.fulfill({ response: res, body: (await res.text()).replace(/(name="zurichjs-analytics" content)(="[^"]*")?/, '$1="phc_test"') });
    },
  );
  if (before) await page.addInitScript(before);
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  return requests.filter((u) => u.includes('posthog'));
}

test('cookieless, with nothing recorded and no query or fragment sent', async ({ page, context }) => {
  const seen = await open(page, '/events?token=SECRET&utm_source=x#SECRET');
  expect(seen).toEqual(['https://eu-assets.i.posthog.com/static/array.js']);
  const init = await page.evaluate(() => {
    const { key, options } = (window as unknown as { __init: { key: string; options: Record<string, unknown> & { before_send: (e: unknown) => unknown } } }).__init;
    const url = location.href;
    const sent = options.before_send({
      uuid: 'u',
      event: '$pageview',
      timestamp: 't',
      $set: { email: 'a@b.ch' },
      $set_once: { $initial_current_url: url },
      properties: {
        token: 'phc_test',
        distinct_id: '$posthog_cookieless',
        $cookieless_mode: true,
        $current_url: url,
        $pathname: '/x',
        $referrer: url,
        ph_keyword: 'SECRET',
        title: 'SECRET',
        $host: 'h',
        $session_id: 's',
        $device_id: 'd',
      },
    });
    return {
      key,
      url,
      sent,
      dropped: ['$autocapture', '$identify', '$snapshot', '$pageleave', 'anything'].map((event) => options.before_send({ event, properties: {} })),
      options: JSON.parse(JSON.stringify(options)) as Record<string, unknown>,
    };
  });
  expect(init.url).toContain('SECRET');
  expect(init.key).toBe('phc_test');
  expect(init.options).toEqual({
    api_host: 'https://eu.i.posthog.com',
    cookieless_mode: 'always',
    persistence: 'memory',
    person_profiles: 'never',
    respect_dnt: true,
    capture_pageview: true,
    capture_pageleave: false,
    autocapture: false,
    capture_dead_clicks: false,
    capture_heatmaps: false,
    capture_performance: false,
    capture_exceptions: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_external_dependency_loading: true,
    advanced_disable_flags: true,
    save_referrer: false,
    save_campaign_params: false,
  });
  expect(init.sent).toEqual({
    uuid: 'u',
    event: '$pageview',
    timestamp: 't',
    properties: {
      token: 'phc_test',
      distinct_id: '$posthog_cookieless',
      $cookieless_mode: true,
      $host: 'h',
      $current_url: `${new URL(init.url).origin}/events`,
      $pathname: '/events',
    },
  });
  expect(init.dropped).toEqual([null, null, null, null, null]);
  expect(await context.cookies()).toEqual([]);
});

test('forgets what an earlier visit stored', async ({ page, context }) => {
  await context.addCookies([{ name: 'ph_phc_test_posthog', value: 'old', domain: 'localhost', path: '/' }]);
  await open(page, '/events', `localStorage.setItem('ph_phc_test_posthog', 'old'); localStorage.setItem('other', 'kept');`);
  expect(await context.cookies()).toEqual([]);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ph_') || k === 'other'))).toEqual(['other']);
});

for (const [name, script] of [
  ['Do Not Track', `Object.defineProperty(navigator, 'doNotTrack', { get: () => '1' })`],
  ['Global Privacy Control', `Object.defineProperty(navigator, 'globalPrivacyControl', { get: () => true })`],
] as const)
  test(`${name}: nothing is loaded`, async ({ page }) => {
    expect(await open(page, '/events', script)).toEqual([]);
  });

test('nothing is loaded on a page that is not listed, or on an address nobody built', async ({ page }) => {
  expect(await open(page, '/contact')).toEqual([]);
  expect(await open(page, '/events/no-such-meetup-SECRET')).toEqual([]);
});

test('security.txt names the shared address and expires a year after the build', async ({ request }) => {
  const res = await request.get('/.well-known/security.txt');
  expect(res.headers()['content-type']).toContain('text/plain');
  const text = await res.text();
  expect(text).toContain('Contact: mailto:hello@zurichjs.com\n');
  expect(text).toMatch(/^Expires: \d{4}-\d\d-\d\dT[\d:.]+Z$/m);
});
