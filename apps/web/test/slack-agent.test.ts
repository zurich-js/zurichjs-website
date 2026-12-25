/** The organiser bot's event endpoint and its background turn: nothing is lost silently. */
import { createHmac } from 'node:crypto';
import { signInternal } from '@zurichjs/agent';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import background from '../netlify/functions/slack-agent-background.mts';
import events from '../netlify/functions/slack-events.mts';

const SECRET = 'slack-signing-secret';
const mention = { type: 'event_callback', event: { type: 'app_mention', channel: 'CAGENT', user: 'U1', text: '<@UBOT> hi', ts: '5.0' } };
const event = (headers: Record<string, string> = {}, payload: object = mention) => {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = `v0=${createHmac('sha256', SECRET).update(`v0:${ts}:${body}`).digest('hex')}`;
  return new Request('https://zurichjs.com/x', { method: 'POST', headers: { 'x-slack-request-timestamp': ts, 'x-slack-signature': signature, ...headers }, body });
};
const job = async (text: string) => {
  const body = JSON.stringify({ channel: 'CAGENT', ts: '5.0', threadTs: '5.0', user: 'U1', text });
  return new Request('https://zurichjs.com/x', { method: 'POST', headers: { 'x-agent-signature': await signInternal(SECRET, body) }, body });
};

let handover: () => Response;
let calls: { url: string; body: string }[];
beforeEach(() => {
  calls = [];
  handover = () => new Response(null, { status: 202 });
  for (const [k, v] of Object.entries({
    SLACK_SIGNING_SECRET: SECRET,
    SLACK_AGENT_BOT_TOKEN: 'x',
    SLACK_AGENT_CHANNEL_ID: 'CAGENT',
    URL: 'https://zurichjs.com',
    DATABASE_URL: '',
    MEMBERSHIP_DB_URL: '',
    LLM_MODEL: '',
  }))
    vi.stubEnv(k, v);
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), body: String(init.body ?? '') });
    if (String(url).includes('/.netlify/functions/')) return handover();
    return Response.json({ ok: true, user_id: 'UBOT', messages: [] });
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const posts = () => calls.filter((c) => c.url.endsWith('chat.postMessage')).map((c) => (JSON.parse(c.body) as { text: string }).text);

describe('slack-events', () => {
  it('hands a mention over', async () => {
    expect((await events(event())).status).toBe(200);
    expect(calls.map((c) => c.url)).toEqual(['https://zurichjs.com/.netlify/functions/slack-agent-background']);
  });

  it.each([
    ['answers with an error', () => new Response(null, { status: 500 })],
    [
      'cannot be reached',
      () => {
        throw new Error('fetch failed');
      },
    ],
  ])('asks Slack to send it again when the background function %s', async (_what, answer) => {
    handover = answer;
    expect((await events(event())).status).toBe(500);
  });

  it('works on a retry after an error, and drops one that is only about time', async () => {
    await events(event({ 'x-slack-retry-num': '1', 'x-slack-retry-reason': 'http_timeout' }));
    expect(calls).toHaveLength(0);
    await events(event({ 'x-slack-retry-num': '1', 'x-slack-retry-reason': 'http_error' }));
    expect(calls).toHaveLength(1);
  });

  it('ignores other channels', async () => {
    expect((await events(event({}, { ...mention, event: { ...mention.event, channel: 'COTHER' } }))).status).toBe(200);
    expect(calls).toHaveLength(0);
  });
});

describe('slack-agent-background', () => {
  it('refuses an unsigned job', async () => {
    expect((await background(new Request('https://zurichjs.com/x', { method: 'POST', body: '{}' }))).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it('answers help without a model', async () => {
    await background(await job('<@UBOT> what all can you do?'));
    expect(posts()).toEqual([expect.stringContaining('*What I can do*')]);
  });

  it('says in the thread that it failed, and that nothing was changed', async () => {
    await background(await job('<@UBOT> cancel November'));
    expect(posts()).toEqual(['Sorry, something went wrong (LLM_MODEL is not set). Nothing was changed.']);
  });
});
