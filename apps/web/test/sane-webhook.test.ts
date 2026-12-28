import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { acceptSaneEvent, type SaneWebhookDeps } from '../src/server/sane-webhook.ts';

const NOW = Date.parse('2027-01-10T12:00:00Z');
const key = Buffer.from('a test key that is long enough 32');
const SANE_WEBHOOK_SECRET = `whsec_${key.toString('base64')}`;
const settings = { apiUrl: 'https://api.sane.test', webUrl: 'https://sane.test', organization: 'zurichjs-test' };

function delivery(
  type: string,
  {
    id = 'msg_1',
    at = NOW,
    occurredAt = '2027-01-10T11:59:58Z',
    headers = {},
    tamper = '',
  }: { id?: string; at?: number; occurredAt?: string; headers?: Record<string, string>; tamper?: string } = {},
) {
  const body = JSON.stringify({ id, type, occurredAt, data: { eventId: 'e', ticketId: null, orderId: null } });
  const timestamp = String(Math.floor(at / 1000));
  const signature = `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
  return new Request('https://zurichjs.test/api/sane/webhook', {
    method: 'POST',
    headers: { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': signature, ...headers },
    body: body + tamper,
  });
}

function setup({ builtAt = '2027-01-10T09:00:00Z', built = 'open', now = 'open', env = { SANE_WEBHOOK_SECRET } as Record<string, string> } = {}) {
  const queue = vi.fn(async () => {});
  const fetchImpl = (async (url: URL | string) =>
    String(url) === 'https://zurichjs.test/state-changes.json'
      ? Response.json({ builtAt, times: [], tickets: { feb: built } })
      : Response.json({ upcoming: [{ slug: 'feb', ticketState: now }] })) as typeof fetch;
  const deps: SaneWebhookDeps = { queue, env, settings, fetch: fetchImpl, now: NOW };
  return { queue, deps, send: (r: Request) => acceptSaneEvent(r, deps) };
}

describe('Sane’s webhook', () => {
  it.each(['event.published', 'event.updated', 'event.unpublished', 'event.cancelled'])('%s queues a build', async (type) => {
    const s = setup();
    expect(await (await s.send(delivery(type))).json()).toEqual({ ok: true, queued: true });
    expect(s.queue).toHaveBeenCalledOnce();
  });

  it('queues one for a ticket only when an event sold out or has seats again', async () => {
    const same = setup();
    expect((await same.send(delivery('ticket.issued'))).status).toBe(200);
    expect(same.queue).not.toHaveBeenCalled();
    const gone = setup({ now: 'sold_out' });
    await gone.send(delivery('ticket.issued'));
    expect(gone.queue).toHaveBeenCalledOnce();
    const back = setup({ built: 'sold_out' });
    await back.send(delivery('ticket.cancelled'));
    expect(back.queue).toHaveBeenCalledOnce();
  });

  it('queues nothing on a deploy preview, whose store production’s rebuilds read', async () => {
    const s = setup();
    s.deps.preview = true;
    expect(await (await s.send(delivery('event.updated'))).json()).toEqual({ ok: true, queued: false });
    expect((await s.send(delivery('event.updated', { tamper: ' ' }))).status).toBe(401);
    expect(s.queue).not.toHaveBeenCalled();
  });

  it('queues one when it cannot tell', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = setup();
    s.deps.fetch = async () => Promise.reject(new TypeError('down'));
    await s.send(delivery('order.paid'));
    expect(s.queue).toHaveBeenCalledOnce();
  });

  it('does nothing for a change the deploy already has, such as a delivery sent again', async () => {
    const s = setup({ builtAt: '2027-01-10T12:02:00Z' });
    expect(await (await s.send(delivery('event.updated'))).json()).toEqual({ ok: true, queued: false });
    expect(s.queue).not.toHaveBeenCalled();
  });

  it('accepts the test message and types it does not know, without a build', async () => {
    const s = setup();
    for (const type of ['webhook.test', 'check_in.recorded', 'something.new']) expect((await s.send(delivery(type))).status).toBe(200);
    expect(s.queue).not.toHaveBeenCalled();
  });

  it('refuses what Sane did not sign, or signed more than five minutes ago', async () => {
    const s = setup();
    const refused = [
      delivery('event.updated', { tamper: ' ' }),
      delivery('event.updated', { headers: { 'webhook-id': 'msg_2' } }),
      delivery('event.updated', { headers: { 'webhook-signature': '' } }),
      delivery('event.updated', { headers: { 'webhook-signature': 'v1,AAAA' } }),
      delivery('event.updated', { at: NOW - 5 * 60_000 - 1_000 }),
      delivery('event.updated', { at: NOW + 5 * 60_000 + 1_000 }),
    ];
    for (const r of refused) expect((await s.send(r)).status).toBe(401);
    expect(s.queue).not.toHaveBeenCalled();
  });

  it('takes any of several signatures, as while a secret is being replaced', async () => {
    const s = setup();
    const good = delivery('event.updated');
    const r = new Request(good, {
      headers: { ...Object.fromEntries(good.headers), 'webhook-signature': `v1,${Buffer.alloc(32).toString('base64')} ${good.headers.get('webhook-signature')}` },
    });
    expect((await s.send(r)).status).toBe(200);
  });

  it('does not exist without its secret', async () => {
    expect((await setup({ env: {} }).send(delivery('event.updated'))).status).toBe(404);
  });

  it('answers an error, so Sane tries again, when the build cannot be queued', async () => {
    const s = setup();
    s.queue.mockRejectedValue(new Error('blobs down'));
    await expect(s.send(delivery('event.updated'))).rejects.toThrow('blobs down');
  });
});
