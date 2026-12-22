/**
 * Slack plumbing for the content agent: request signatures, the Web API calls we use,
 * thread → model messages, and Block Kit for the "here is what I changed" reply.
 */
import type { ModelMessage } from 'ai';
import type { DraftChange, EarlierChanges } from './drafts.ts';
import { clip, escMrkdwn, redactEmails } from './mrkdwn.ts';
import { byPublishOrder, encodeButton } from './publish.ts';
import { slackCaller, wholeThread } from './slack-http.ts';
import { formatZurich } from './time.ts';

type Env = Record<string, string | undefined>;

/* ---------------------------------------------------------------- signatures */

// In their own module, so the CFP bot (src/cfp) can verify Slack requests without importing this file.
export { signInternal, verifyInternal, verifySlackRequest } from './signatures.ts';

/* ---------------------------------------------------------------- web API */

/** Slack refuses a message with more blocks, and a section with more than 3000 characters. */
const MAX_BLOCKS = 50;
const MAX_SECTION = 2900;

export interface SlackMessage {
  ts: string;
  user?: string;
  bot_id?: string;
  text?: string;
  thread_ts?: string;
}

export interface SlackApi {
  botUserId(): Promise<string>;
  replies(channel: string, ts: string): Promise<SlackMessage[]>;
  post(channel: string, threadTs: string, text: string, blocks?: unknown[]): Promise<void>;
  /** Rewrites a message the bot posted (a card after its button was pressed). */
  update(channel: string, ts: string, text: string, blocks: unknown[]): Promise<void>;
  react(channel: string, ts: string, name: string): Promise<void>;
}

export function slackApi(env: Env, fetchImpl: typeof fetch = fetch): SlackApi {
  const token = env.SLACK_AGENT_BOT_TOKEN;
  if (!token) throw new Error('SLACK_AGENT_BOT_TOKEN is not set');
  const call = slackCaller(token, fetchImpl);
  let me: string | undefined;
  return {
    botUserId: async () => (me ??= (await call<{ user_id: string }>('auth.test', {})).user_id),
    replies: (channel, ts) => wholeThread<SlackMessage>(call, channel, ts),
    async post(channel, thread_ts, text, blocks) {
      const first = blocks?.slice(0, MAX_BLOCKS);
      await call('chat.postMessage', { channel, thread_ts, text, ...(first ? { blocks: first } : {}), unfurl_links: false });
      for (let i = MAX_BLOCKS; blocks && i < blocks.length; i += MAX_BLOCKS)
        await call('chat.postMessage', { channel, thread_ts, text: '(continued)', blocks: blocks.slice(i, i + MAX_BLOCKS), unfurl_links: false });
    },
    update: async (channel, ts, text, blocks) => void (await call('chat.update', { channel, ts, text, blocks })),
    react: async (channel, timestamp, name) => void (await call('reactions.add', { channel, timestamp, name }).catch(() => undefined)),
  };
}

/** Marks a thread message the bot was not asked in: people talking to each other. */
export const CONTEXT_ONLY = '[Context only, not addressed to you]';
/** Marks a message that mentioned the bot: its mention is cut out, so the model could not tell otherwise. */
export const REQUEST = '[Addressed to you]';

/**
 * The thread as model messages, up to the message that mentioned the bot (`upToTs`). The bot's own
 * posts are the assistant. People's messages that mention the bot are marked as requests; the others are
 * people talking to each other in the thread, kept as context and marked so the model never acts
 * on them (owner, 10th November 2026: the bot acts only when mentioned, also in threads).
 * Consecutive people's messages are joined into one user message. Email addresses in the bot's own
 * posts (member cards and outcomes) are removed: they are for the organisers, not for the model provider.
 */
export function threadToMessages(thread: SlackMessage[], botUserId: string, upToTs?: string): ModelMessage[] {
  const mention = new RegExp(`<@${botUserId}>`, 'g');
  const out: ModelMessage[] = [];
  for (const m of thread) {
    if (!m.text?.trim()) continue;
    if (upToTs && Number(m.ts) > Number(upToTs)) break;
    if (m.user === botUserId || m.bot_id) {
      out.push({ role: 'assistant', content: redactEmails(m.text) });
      continue;
    }
    const asked = m.text.includes(`<@${botUserId}>`);
    const line = `${asked ? REQUEST : CONTEXT_ONLY} <@${m.user}>: ${m.text.replace(mention, '').trim()}`;
    const last = out.at(-1);
    if (last?.role === 'user' && typeof last.content === 'string') last.content = `${last.content}\n\n${line}`;
    else out.push({ role: 'user', content: line });
  }
  return out;
}

/* ---------------------------------------------------------------- Block Kit */

const LABELS: Record<string, string> = {
  title: 'Title',
  status: 'Status',
  datetime: 'Starts',
  endsAt: 'Ends',
  dateText: 'Month',
  venue: 'Venue',
  location: 'Venue (legacy)',
  address: 'Address (legacy)',
  venueNote: 'Venue note',
  description: 'Description',
  meetupUrl: 'Meetup link',
  practical: 'Good to know',
  agenda: 'Programme',
  twintNote: 'Twint note',
  talks: 'Running order',
  durationMinutes: 'Length (minutes)',
  type: 'Kind',
  speakers: 'Speakers',
  talkReference: 'Talk',
  reviewNotes: 'Review notes',
  isVisible: 'On the site',
  legacySlugs: 'Old URLs (redirect)',
  talkReferences: 'Talks',
  name: 'Name',
  bio: 'Bio',
  image: 'Photo',
  tags: 'Topics',
  level: 'Level',
};
/** Legacy mirrors of the venue are kept in sync but not worth showing twice. */
const HIDDEN = new Set(['location', 'address', 'id', '_type', 'reviewedAt', 'convertedToTalk', 'language']);

function readable(field: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if ((field === 'datetime' || field === 'endsAt') && typeof v === 'string') return formatZurich(v);
  if (field === 'venue' && typeof v === 'object') {
    const x = v as Record<string, string | undefined>;
    return [x.name, x.street, [x.zip, x.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  }
  if (Array.isArray(v))
    return (
      v
        .map((i) =>
          typeof i === 'object' && i
            ? Object.entries(i)
                .filter(([k]) => !k.startsWith('_'))
                .map(([, x]) => x)
                .join(' · ')
            : String(i),
        )
        .join('\n') || '—'
    );
  return clip(String(v), 280);
}
const show = (field: string, v: unknown) => escMrkdwn(readable(field, v));
const label = (field: string) => LABELS[field] ?? field;

/** Text as sections, split at line ends where it is too long for one. */
export function textBlocks(text: string): unknown[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > MAX_SECTION) {
    const line = rest.lastIndexOf('\n', MAX_SECTION);
    const at = line > 0 ? line : MAX_SECTION;
    parts.push(rest.slice(0, at));
    rest = rest.slice(at).replace(/^\n+/, '');
  }
  if (rest) parts.push(rest);
  return parts.map((t) => ({ type: 'section', text: { type: 'mrkdwn', text: t } }));
}

function earlierNote(e: EarlierChanges): string {
  switch (e.kind) {
    case 'never-published':
      return ':information_source: This draft was never published: Publish puts all of it live, Discard deletes it.';
    case 'fields': {
      const fields = e.fields.filter((f) => !HIDDEN.has(f)).map((f) => escMrkdwn(label(f)));
      return `:information_source: The draft already had unpublished changes${fields.length ? ` (${fields.join(', ')})` : ''}. Publish and Discard cover them too.`;
    }
    default: {
      const _exhaustive: never = e;
      return _exhaustive;
    }
  }
}

/** Documents one button can name: Slack allows 2000 characters in its value. */
const PER_BUTTON = 40;

function publishButtons(changes: DraftChange[]): unknown[] {
  const rows: unknown[] = [];
  // Referenced documents first, so pressing the rows from top to bottom publishes them in the right order.
  const ordered = byPublishOrder(changes);
  for (let i = 0; i < ordered.length; i += PER_BUTTON) {
    const part = ordered.slice(i, i + PER_BUTTON);
    const value = encodeButton(part);
    const which = ordered.length === 1 ? '' : part.length === ordered.length ? ` all ${ordered.length}` : ` ${i + 1}–${i + part.length} of ${ordered.length}`;
    const earlier = part.some((c) => c.earlier);
    rows.push({
      type: 'actions',
      elements: [
        { type: 'button', style: 'primary', text: { type: 'plain_text', text: `Publish${which}` }, action_id: 'publish', value },
        {
          type: 'button',
          text: { type: 'plain_text', text: ordered.length === 1 ? 'Discard draft' : part.length === ordered.length ? 'Discard all' : `Discard${which}` },
          action_id: 'discard',
          value,
          ...(earlier
            ? {
                confirm: {
                  title: { type: 'plain_text', text: 'Discard earlier changes too?' },
                  text: { type: 'plain_text', text: 'There were unpublished changes before this request. Discarding deletes those as well.' },
                  confirm: { type: 'plain_text', text: 'Discard' },
                  deny: { type: 'plain_text', text: 'Cancel' },
                  style: 'danger',
                },
              }
            : {}),
        },
      ],
    });
  }
  return rows;
}

export interface BlockOptions {
  studioUrl: string;
  /** Draft preview site (SANITY_PERSPECTIVE=drafts); optional. */
  previewUrl?: string;
}

/** One section per changed document (the first ones; Publish covers every one), then Publish / Discard. */
export function changeBlocks(text: string, changes: DraftChange[], o: BlockOptions): unknown[] {
  const blocks = textBlocks(text);
  const SHOWN = 12;
  for (const c of changes.slice(0, SHOWN)) {
    const lines = c.fields
      .filter((f) => !HIDDEN.has(f.field))
      .map((f) => `*${label(f.field)}:* ${c.created ? show(f.field, f.after) : `${show(f.field, f.before)} → ${show(f.field, f.after)}`}`);
    const links = [
      `<${o.studioUrl}/intent/edit/id=${c.id};type=${c.type}|Open in Studio>`,
      o.previewUrl && c.slug ? `<${o.previewUrl}/events/${c.slug}|Preview draft>` : null,
    ].filter(Boolean);
    const head = `*${c.created ? 'New draft' : 'Draft changes'}: ${escMrkdwn(c.title)}*${c.slug ? ` (\`/events/${c.slug}\`)` : ''}`;
    blocks.push(
      { type: 'divider' },
      { type: 'section', text: { type: 'mrkdwn', text: clip(`${head}\n${lines.join('\n')}`, MAX_SECTION) } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: `${links.join(' · ')} · Not live until published.${c.earlier ? `\n${earlierNote(c.earlier)}` : ''}` }] },
    );
  }
  if (changes.length > SHOWN) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `…and ${changes.length - SHOWN} more drafts, all covered by the buttons.` }] });
  if (changes.length > 1) blocks.push({ type: 'divider' });
  return [...blocks, ...publishButtons(changes)];
}
