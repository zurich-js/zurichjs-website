/**
 * What must hold when things go wrong around a turn: several tools in one step, a model that fails
 * halfway, drafts someone else already started, long threads, Slack's size limits, and a publish
 * that stops in the middle.
 */
import { MockLanguageModelV4 } from 'ai/test';
import { tool } from 'ai';
import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import {
  ChangeLog,
  buildTools,
  changeBlocks,
  decodeButton,
  encodeButton,
  handleButton,
  handleTalkEmailClick,
  isHelpRequest,
  redactEmails,
  runTurn,
  SEND_TALK_EMAIL,
  slackApi,
  systemPrompt,
  threadToMessages,
  withAsked,
  zurichToUtcIso,
  type DraftChange,
  type SanityDoc,
} from '../src/index.ts';
import { call, scripted, step } from './cfp-fakes.ts';
import { NOV, fakeStore } from './fake-store.ts';

const SLUG = 'zurichjs-meetup-november-2026';
const now = () => new Date('2026-11-01T10:00:00Z');
const user = [{ role: 'user' as const, content: 'go' }];
const run = async (tools: ReturnType<typeof buildTools>, name: string, input: unknown) =>
  (tools[name]!.execute as (i: unknown, o: unknown) => Promise<Record<string, unknown>>)(input, { toolCallId: 'x', messages: [] });
const update = (f: ReturnType<typeof fakeStore>, input: object, log = new ChangeLog()) => run(buildTools(f.store, log, now), 'updateEventDraft', { slug: SLUG, ...input });
const ref = (id: string) => ({ _type: 'reference', _ref: id, _key: id });
const speaker = (id: string, extra: object = {}): SanityDoc => ({ _id: id, _type: 'speaker', name: id, id: { current: id }, isVisible: true, ...extra });
const proposal = (id: string, by: string): SanityDoc => ({
  _id: id,
  _type: 'talkSubmission',
  title: `Talk ${id}`,
  description: 'An abstract.',
  durationMinutes: 20,
  status: 'approved',
  speakers: [ref(by)],
});
const change = (n: number, extra: Partial<DraftChange> = {}): DraftChange => ({
  id: `doc-${n}-aaaa-bbbb-cccc-dddddddddddd`,
  type: 'talk',
  title: `T${n}`,
  created: false,
  fields: [{ field: 'title', before: 'a', after: 'b' }],
  ...extra,
});
const options = { studioUrl: 'https://studio.example' };

describe('a turn', () => {
  it('keeps both talks when the model schedules two proposals in one step', async () => {
    const f = fakeStore([{ ...NOV, talks: [] }, speaker('ada'), speaker('grace'), proposal('p1', 'ada'), proposal('p2', 'grace')]);
    const model = scripted([
      step([call('1', 'scheduleProposal', { proposal: 'p1', event: SLUG }), call('2', 'scheduleProposal', { proposal: 'p2', event: SLUG })], 'tool-calls'),
      step([{ type: 'text', text: 'Both are on.' }], 'stop'),
    ]);
    await runTurn({ model, store: f.store, messages: user, now });
    expect(f.draftOf('evt-nov')!.talks).toHaveLength(2);
  });

  it('after a timeout: reports the write that was under way, and starts none that waited', async () => {
    const f = fakeStore([NOV]);
    const patch = f.store.saveDraft;
    f.store.saveDraft = async (doc) => {
      await new Promise((r) => setTimeout(r, 80));
      return patch(doc);
    };
    const abort = new AbortController();
    let late = 0;
    const model = scripted([step([call('1', 'updateEventDraft', { slug: SLUG, status: 'full' }), call('2', 'late', {})], 'tool-calls')]);
    const real = AbortSignal.any;
    const spy = vi.spyOn(globalThis.AbortSignal, 'any').mockImplementation((signals) => real.call(AbortSignal, [...signals, abort.signal]));
    setTimeout(() => abort.abort(new Error('timeout')), 20);
    const extra = {
      instructions: '',
      tools: { late: tool({ inputSchema: z.object({}), execute: async () => ++late }) },
    };
    const r = await runTurn({ model, store: f.store, messages: user, now, extra });
    spy.mockRestore();
    expect(r.changes.map((c) => c.id)).toEqual(['evt-nov']);
    expect(late).toBe(0);
  });

  it('still returns the drafts it changed when the model then fails', async () => {
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: (async () => {
        if (n++) throw new Error('overloaded');
        return step([call('1', 'updateEventDraft', { slug: SLUG, status: 'full' })], 'tool-calls');
      }) as never,
    });
    const r = await runTurn({ model, store: fakeStore([NOV]).store, messages: user, now });
    expect(r.changes.map((c) => c.id)).toEqual(['evt-nov']);
    expect(r.error).toBeInstanceOf(Error);
    expect(r.text).toContain('Something went wrong');
  });

  it('says that it stopped early at the step limit, even with a draft changed', async () => {
    const model = new MockLanguageModelV4({ doGenerate: (async () => step([call('1', 'updateEventDraft', { slug: SLUG, status: 'full' })], 'tool-calls')) as never });
    const r = await runTurn({ model, store: fakeStore([NOV]).store, messages: user, now, maxSteps: 2 });
    expect(r.text).toContain('I stopped before I was finished');
    expect(r.changes).toHaveLength(1);
  });

  it('cannot notify the whole channel', async () => {
    const r = await runTurn({ model: scripted([step([{ type: 'text', text: 'Hi <!channel> and <@U1>' }], 'stop')]), store: fakeStore([NOV]).store, messages: user, now });
    expect(r.text).toBe('Hi &lt;!channel> and <@U1>');
  });
});

describe('drafts', () => {
  it('never store our own hasDraft mark', async () => {
    const f = fakeStore([NOV]);
    await update(f, { status: 'full' });
    const { _rev, ...live } = NOV;
    expect(f.draftOf('evt-nov')).toEqual({ ...live, _id: 'drafts.evt-nov', status: 'full' });
  });

  it('say which unpublished changes were there before, and ask before discarding those', async () => {
    const f = fakeStore([NOV, { ...NOV, _id: 'drafts.evt-nov', _rev: 'r2', description: 'Someone is rewriting this in the Studio, at some length.' }]);
    const log = new ChangeLog();
    await update(f, { status: 'full' }, log);
    await update(f, { venueNote: 'Ring twice' }, log);
    expect(log.list()[0]!.earlier).toEqual({ kind: 'fields', fields: ['description'] });
    const blocks = JSON.stringify(changeBlocks('ok', log.list(), options));
    expect(blocks).toContain('already had unpublished changes (Description)');
    expect(blocks).toContain('Discard earlier changes too?');
    const clean = new ChangeLog();
    await update(fakeStore([NOV]), { status: 'full' }, clean);
    expect(JSON.stringify(changeBlocks('ok', clean.list(), options))).not.toContain('earlier changes');
  });

  it('are found by the live slug when the draft has another one', async () => {
    const f = fakeStore([NOV, { ...NOV, _id: 'drafts.evt-nov', id: { current: 'new-slug' } }]);
    await update(f, { status: 'full' });
    expect(f.draftOf('evt-nov')).toMatchObject({ status: 'full', id: { current: 'new-slug' } });
  });

  it('refuse a change based on an old version', async () => {
    const f = fakeStore([{ ...NOV, _id: 'drafts.evt-nov' }]);
    const read = f.store.query;
    f.store.query = async (...args) => {
      const seen = structuredClone(await read(...(args as Parameters<typeof read>)));
      f.db.get('drafts.evt-nov')!._rev = 'edited-meanwhile';
      return seen as never;
    };
    await expect(update(f, { status: 'full' })).rejects.toThrow('changed in the meantime');
  });
});

describe('event edits', () => {
  it('keep what the tool cannot set when the venue stays the same, and drop it for another venue', async () => {
    const venue = { name: 'Venue AG', street: 'Hardstrasse 201', city: 'Zürich', accessibility: 'Step-free' };
    const f = fakeStore([{ ...NOV, venue }]);
    await update(f, { venue: { name: 'venue ag', directions: '3rd floor' } });
    expect(f.draftOf('evt-nov')!.venue).toMatchObject({ street: 'Hardstrasse 201', accessibility: 'Step-free', directions: '3rd floor' });
    await update(f, { venue: { name: 'Venue AG', street: 'Bahnhofplatz 1' } });
    expect(f.draftOf('evt-nov')!.venue).toEqual({ _type: 'object', city: 'Zürich', name: 'Venue AG', street: 'Bahnhofplatz 1' });
    await update(f, { venue: { name: 'Other AG' } });
    expect(f.draftOf('evt-nov')!.venue).toEqual({ _type: 'object', city: 'Zürich', name: 'Other AG' });
  });

  it('move the end with the date, across the change to summer time', async () => {
    const f = fakeStore([{ ...NOV, endsAt: zurichToUtcIso('2026-11-18', '22:00') }]);
    await update(f, { date: '2027-06-16' });
    expect(f.draftOf('evt-nov')).toMatchObject({ datetime: zurichToUtcIso('2027-06-16', '18:30'), endsAt: zurichToUtcIso('2027-06-16', '22:00') });
  });

  it('put an end after midnight on the next day, and refuse one that is before the start', async () => {
    const f = fakeStore([NOV]);
    await update(f, { endTime: '00:30' });
    expect(f.draftOf('evt-nov')!.endsAt).toBe(zurichToUtcIso('2026-11-19', '00:30'));
    await expect(update(f, { endTime: '17:00' })).rejects.toThrow('before the start');
  });

  it('refuse an end the change to summer time skips', async () => {
    const f = fakeStore([{ ...NOV, datetime: zurichToUtcIso('2027-03-26', '22:00'), endsAt: zurichToUtcIso('2027-03-27', '02:30') }]);
    await expect(update(f, { date: '2027-03-27' })).rejects.toThrow('02:30 does not exist on 2027-03-28');
    await update(f, { date: '2027-04-03' });
    expect(f.draftOf('evt-nov')!.endsAt).toBe(zurichToUtcIso('2027-04-04', '02:30'));
  });

  it('drop the address when only the city is another one', async () => {
    const f = fakeStore([NOV]);
    await update(f, { venue: { name: 'Venue AG', city: 'Zurich', directions: '3rd floor' } });
    expect(f.draftOf('evt-nov')!.venue).toMatchObject({ street: 'Hardstrasse 201' });
    await update(f, { venue: { name: 'Venue AG', city: 'Winterthur' } });
    expect(f.draftOf('evt-nov')!.venue).toEqual({ _type: 'object', name: 'Venue AG', city: 'Winterthur' });
  });

  it('refuse dates and times that do not exist', () => {
    const schema = buildTools(fakeStore([]).store, new ChangeLog(), now).updateEventDraft!.inputSchema as unknown as { safeParse(v: unknown): { success: boolean } };
    expect(schema.safeParse({ slug: SLUG, date: '2027-02-28', doorsTime: '18:30' }).success).toBe(true);
    expect(schema.safeParse({ slug: SLUG, date: '2027-02-30' }).success).toBe(false);
    expect(schema.safeParse({ slug: SLUG, doorsTime: '25:00' }).success).toBe(false);
  });
});

it('putting a proposal on a meetup shows the profile of a speaker who was still hidden, on the card too', async () => {
  const f = fakeStore([{ ...NOV, talks: [] }, speaker('ada', { isVisible: false }), proposal('p1', 'ada')]);
  const log = new ChangeLog();
  const out = await run(buildTools(f.store, log, now), 'scheduleProposal', { proposal: 'p1', event: SLUG });
  expect(out.speakerProfilesNowShown).toEqual(['ada']);
  expect(f.draftOf('ada')!.isVisible).toBe(true);
  expect(f.published().find((d) => d._id === 'ada')!.isVisible).toBe(false);
  expect(log.list().find((c) => c.id === 'ada')!.fields).toEqual([{ field: 'isVisible', before: 'hidden', after: 'shown' }]);
});

it('a proposal from a merged duplicate goes to the profile it was merged into, and the duplicate stays hidden', async () => {
  const f = fakeStore([{ ...NOV, talks: [] }, speaker('ada', { legacySlugs: ['dup'] }), speaker('dup', { isVisible: false }), proposal('p1', 'dup')]);
  const out = await run(buildTools(f.store, new ChangeLog(), now), 'scheduleProposal', { proposal: 'p1', event: SLUG });
  expect(out.speakerProfilesNowShown ?? []).toEqual([]);
  expect(f.draftOf('dup')).toBeUndefined();
  for (const id of ['p1', out.talk as string]) expect(f.draftOf(id)!.speakers).toMatchObject([{ _ref: 'ada' }]);
});

it('follows merges to the last profile, and drops a duplicate listed next to it', async () => {
  const f = fakeStore([
    { ...NOV, talks: [] },
    speaker('dup', { isVisible: false }),
    speaker('middle', { isVisible: false, legacySlugs: ['dup'] }),
    speaker('last', { legacySlugs: ['middle', 'dup'] }),
    { ...proposal('p1', 'dup'), speakers: [ref('dup'), ref('last')] },
  ]);
  await run(buildTools(f.store, new ChangeLog(), now), 'scheduleProposal', { proposal: 'p1', event: SLUG });
  expect(f.draftOf('middle')).toBeUndefined();
  expect((f.draftOf('p1')!.speakers as { _ref: string }[]).map((s) => s._ref)).toEqual(['last']);
});

describe('what the model reads', () => {
  it('has no email address from the bot’s own posts, in either of Slack’s forms', () => {
    const out = threadToMessages(
      [{ ts: '1', user: 'UBOT', text: '<@U1> reminded *Ada* (<mailto:ada@example.com|ada@example.com>), (bob@example.org) and alan@example.co.uk.' }],
      'UBOT',
    );
    expect(out[0]!.content).toBe('<@U1> reminded *Ada* ([email]), ([email]) and [email].');
    expect(redactEmails('jörg@zürich.ch, a.b+c@mail.example.org')).toBe('[email], [email]');
    for (const t of ['https://www.youtube.com/@zurichjs/video.html', 'https://maps.google.com/x/@47.38,8.53,17z/a.b', 'react@19.1.0', '<@U1>']) expect(redactEmails(t)).toBe(t);
    const started = performance.now();
    redactEmails('@'.repeat(20_000) + 'a.'.repeat(20_000));
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('is the whole thread, page by page, with the message that asked', async () => {
    const cursors: (string | null)[] = [];
    const fetch = (async (_url: string, init: RequestInit) => {
      const cursor = new URLSearchParams(String(init.body)).get('cursor');
      cursors.push(cursor);
      return Response.json(cursor ? { ok: true, messages: [{ ts: '3' }] } : { ok: true, messages: [{ ts: '1' }, { ts: '2' }], response_metadata: { next_cursor: 'next' } });
    }) as typeof globalThis.fetch;
    const thread = await slackApi({ SLACK_AGENT_BOT_TOKEN: 'x' }, fetch).replies('C', '1');
    expect(thread.map((m) => m.ts)).toEqual(['1', '2', '3']);
    expect(cursors).toEqual([null, 'next']);
    expect(withAsked(thread, { ts: '3' })).toBe(thread);
    expect(withAsked(thread, { ts: '2.5' }).map((m) => m.ts)).toEqual(['1', '2', '2.5']);
  });

  it('lists members and sponsors as a topic only when those tools are there', () => {
    expect(systemPrompt(now())).not.toContain('sponsor counts');
    expect(systemPrompt(now(), 'Membership')).toContain('sponsor counts');
  });

  it('is not asked for help it can give itself', () => {
    for (const t of ['help', '<@UBOT> what all can you do?', 'What can you do for us?', 'what do you do']) expect(isHelpRequest(t), t).toBe(true);
    for (const t of ['help Ada with her talk', 'what can you do about the venue?']) expect(isHelpRequest(t), t).toBe(false);
  });
});

describe('Slack’s limits', () => {
  type Block = { type: string; text?: { text: string }; elements?: { value?: string }[] };

  it('are kept for a long reply and many drafts, and the buttons cover every draft', () => {
    const changes = Array.from({ length: 95 }, (_, i) => change(i, i === 94 ? { type: 'speaker' } : {}));
    const blocks = changeBlocks('A line of the reply.\n'.repeat(400), changes, options) as Block[];
    for (const b of blocks) expect((b.text?.text ?? '').length).toBeLessThanOrEqual(3000);
    const publish = blocks.filter((b) => b.type === 'actions').map((b) => b.elements![0]!.value!);
    for (const v of publish) expect(v.length).toBeLessThanOrEqual(2000);
    const ids = publish.flatMap((v) => decodeButton(v).items.map((i) => i.id));
    expect(new Set(ids)).toEqual(new Set(changes.map((c) => c.id)));
    // A speaker goes live before the talks that point at them, so it is behind the first button.
    expect(ids[0]).toBe(changes[94]!.id);
  });

  it('split a message with more than 50 blocks', async () => {
    const sent: { blocks: unknown[] }[] = [];
    const fetch = (async (_url: string, init: RequestInit) => (sent.push(JSON.parse(String(init.body))), Response.json({ ok: true }))) as typeof globalThis.fetch;
    await slackApi({ SLACK_AGENT_BOT_TOKEN: 'x' }, fetch).post(
      'C',
      '1',
      'hi',
      Array.from({ length: 120 }, () => ({ type: 'divider' })),
    );
    expect(sent.map((m) => m.blocks.length)).toEqual([50, 50, 20]);
  });

  it('do not let a title or a value break out of the card', () => {
    const json = JSON.stringify(
      changeBlocks('ok', [change(1, { title: 'A <!channel> & <https://evil.example|link>', fields: [{ field: 'title', before: null, after: '<!here>' }] })], options),
    );
    expect(json).toContain('A &lt;!channel&gt; &amp; &lt;https://evil.example|link&gt;');
    expect(json).not.toContain('<!here>');
  });

  it('buttons posted before the short value still work', () => {
    const items = [{ id: 'a', type: 'events' }];
    expect(decodeButton(JSON.stringify(items[0]))).toEqual({ items });
    expect(decodeButton(JSON.stringify({ items }))).toEqual({ items });
    expect(decodeButton(encodeButton(items))).toEqual({ items });
    expect(() => decodeButton('{"id":1}')).toThrow();
  });
});

it('a publish that stops halfway says what is live, and the next press does the rest', async () => {
  const f = fakeStore([
    { ...speaker('ada'), _id: 'drafts.ada' },
    { ...NOV, _id: 'drafts.evt-nov' },
  ]);
  const publish = f.store.publish;
  let broken = true;
  f.store.publish = async (draft, id) => {
    if (id === 'evt-nov' && broken) throw new Error('timeout');
    return publish(draft, id);
  };
  const value = {
    items: [
      { id: 'evt-nov', type: 'events' },
      { id: 'ada', type: 'speaker' },
    ],
  };
  const first = await handleButton('publish', value, 'U1', new Set(['U1']), f.store);
  expect(first).toMatchObject({ ok: false, message: expect.stringContaining('Published 1 of 2') });
  expect(first.published!.map((p) => p.id)).toEqual(['ada']);
  broken = false;
  expect(await handleButton('publish', value, 'U1', new Set(['U1']), f.store)).toMatchObject({ ok: true });
  expect(f.published().map((d) => d._id)).toEqual(['ada', 'evt-nov']);
});

it('one speaker’s failed email leaves Send open for them only, even days later', async () => {
  const f = fakeStore([
    speaker('ada', { email: 'ada@example.com' }),
    speaker('grace', { email: 'grace@example.com' }),
    { _id: 'talk', _type: 'talk', title: 'Two', speakers: [ref('ada'), ref('grace')] },
    { ...NOV, talks: [ref('talk')] },
    { ...proposal('p1', 'ada'), status: 'scheduled', talkReference: ref('talk') },
  ]);
  const asked: string[][] = [];
  const click = (error?: string, configured = true) =>
    handleTalkEmailClick({
      action: SEND_TALK_EMAIL,
      value: '{"s":"p1","e":"evt-nov"}',
      user: 'U1',
      publishers: new Set(['U1']),
      store: f.store,
      send: async (_t, speakers) =>
        (asked.push(speakers.map((s) => s.id)), speakers).map((s) => (s.id === 'grace' && error ? { speaker: s, sent: false, error } : { speaker: s, sent: configured })),
      now,
    });
  const first = await click('Resend 500');
  expect(first.message).toContain('Sent to ada, but the email to grace did not go out');
  expect(first.card).toBeUndefined();
  expect((await click(undefined, false)).message).toContain('email is not set up');
  expect((await click()).card!.text).toContain('Sent to ada and grace');
  expect(asked).toEqual([['ada', 'grace'], ['grace'], ['grace']]);
  expect((await click()).card!.text).toContain('Already sent');
});
