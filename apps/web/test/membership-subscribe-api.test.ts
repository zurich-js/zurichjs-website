import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as subscribe } from '../src/pages/api/subscribe.ts';
import { ALL as vereinAll, handleInquiry, parseInquiry } from '../src/pages/api/verein-inquiry.ts';
import { resetRateLimits } from '../src/server/rateLimit.ts';

const req = (data: unknown) =>
  new Request('https://zurichjs.com/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof data === 'string' ? data : JSON.stringify(data) });
const body = async (res: Response) => (await res.json()) as Record<string, unknown>;

describe('POST /api/verein-inquiry', () => {
  beforeEach(() => {
    resetRateLimits();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('allows 3 requests per 10 minutes per client, then answers 429', async () => {
    const send = () => handleInquiry(req({ name: 'Anna', email: 'a@b.ch' }), { env: {}, log: () => {} });
    for (let i = 0; i < 3; i++) expect((await send()).status).toBe(200);
    const res = await send();
    expect(res.status).toBe(429);
    expect((await body(res)).error).toContain('hello@zurichjs.com');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('answers 405 for other methods', async () => {
    const res = await vereinAll({} as never);
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });

  it.each([
    ['{bad', undefined],
    [{ email: 'a@b.ch' }, 'name'],
    [{ name: 'Anna', email: 'nope' }, 'email'],
    [{ name: '<b>Anna</b>', email: 'a@b.ch' }, 'name'],
    [{ name: 'Anna', email: 'a@b.ch', tier: 'Gold' }, 'tier'],
    [{ name: 'Anna', email: 'a@b.ch', billingCycle: 'weekly' }, 'billingCycle'],
    [{ name: 'Anna', email: 'a@b.ch', message: 'x'.repeat(2001) }, 'message'],
    [{ name: 'Bot', email: 'a@b.ch', website_url: 'http://spam' }, 'website_url'],
  ])('rejects %o', async (input, field) => {
    const res = await handleInquiry(req(input), { env: {}, log: () => {} });
    expect(res.status).toBe(400);
    const b = await body(res);
    expect(b.ok).toBe(false);
    expect(typeof b.error).toBe('string');
    if (field) expect(b.field).toBe(field);
  });

  it('normalises a valid request', () => {
    expect(parseInquiry({ name: ' Anna ', email: 'A@B.CH', tier: 'Supporter', billingCycle: 'yearly', message: '' })).toEqual({
      ok: true,
      data: { name: 'Anna', email: 'a@b.ch', tier: 'Supporter', billingCycle: 'yearly', message: undefined },
    });
  });

  it('succeeds with stub lines when no channel is configured', async () => {
    const lines: string[] = [];
    const res = await handleInquiry(req({ name: 'Anna', email: 'a@b.ch', tier: 'Basic Member', billingCycle: 'quarterly' }), { env: {}, log: (m) => lines.push(m) });
    expect(await body(res)).toEqual({ ok: true });
    expect(lines.some((l) => l.includes('RESEND_API_KEY missing'))).toBe(true);
    expect(lines.some((l) => l.includes('SLACK_WEBHOOK_URL (or SLACK_BOT_TOKEN + SLACK_DEFAULT_CHANNEL) missing'))).toBe(true);
  });

  it('delivers to email (reply goes to the person) and Slack, with tier and billing, and charges nothing', async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
        return new Response('{"ok":true}', { status: 200 });
      }),
    );
    const env = { RESEND_API_KEY: 're_test', SLACK_WEBHOOK_URL: 'https://hooks.slack.test/x' };
    const res = await handleInquiry(req({ name: 'Anna', email: 'Anna@Example.com', tier: 'Supporter', billingCycle: 'yearly', message: 'Hi' }), { env, log: () => {} });
    expect(await body(res)).toEqual({ ok: true });
    expect(calls.map((c) => c.url).sort()).toEqual(['https://api.resend.com/emails', 'https://hooks.slack.test/x']);
    const mail = calls.find((c) => c.url.includes('resend'))!.body;
    expect(mail).toMatchObject({ to: ['hello@zurichjs.com'], reply_to: 'anna@example.com', subject: 'Membership request (Supporter) from Anna' });
    expect(mail.text).toBe('Name: Anna\nEmail: anna@example.com\nTier: Supporter\nBilling: yearly\nFee shown: CHF 250 a year\nMessage: Hi');
    expect(String(calls.find((c) => c.url.includes('slack'))!.body.text)).toContain('Billing: yearly');
    expect(calls.some((c) => /stripe|tiun/i.test(c.url))).toBe(false);
  });

  it('answers 502 when a configured channel fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('no', { status: 500 })),
    );
    const res = await handleInquiry(req({ name: 'Anna', email: 'a@b.ch' }), { env: { SLACK_WEBHOOK_URL: 'https://hooks.slack.com/x' }, log: () => {} });
    expect(res.status).toBe(502);
  });
});

describe('POST /api/subscribe', () => {
  it('says there is no list, keeps nothing and calls nobody', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    const log = vi.spyOn(console, 'log');
    const res = await subscribe({ request: req({ email: 'anna@b.ch' }) } as never);
    expect(res.status).toBe(410);
    expect(await body(res)).toEqual({ ok: false, error: expect.stringContaining('conf.zurichjs.com') as unknown });
    expect(f).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});
