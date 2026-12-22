import { boardNoticeFromText, renderEmail, type BoardNoticeProps } from '@zurichjs/emails';
import { createHash } from 'node:crypto';
import { createClient, type SanityClient } from '@sanity/client';
import { VOLUNTEER_AVAILABILITY, type FormData, type FormKind, type FormResult } from '@zurichjs/forms';

/**
 * Where submitted forms go. Every channel reads its secret from the
 * environment; when a secret is missing the channel logs a stub line and the
 * form still succeeds, so the site works before every integration is set up.
 */
export type Env = Record<string, string | undefined>;
type Log = (msg: string) => void;

/* ------------------------------------------------------------------ talk proposals (Sane seam) */

export interface TalkProposal {
  name: string;
  email: string;
  title: string;
  format: string;
  abstract?: string;
  level?: string;
  /** Stored as `talkSubmission.tags`. */
  topics?: string[];
  target?: string;
  /** Speaker profile, as on production's CFP. Written only to a NEW speaker document. */
  jobTitle?: string;
  bio?: string;
  linkedin?: string;
  github?: string;
  twitter?: string;
  bluesky?: string;
  company?: string;
  website?: string;
  /** A photo sent with the proposal (checked by the API route: JPEG, PNG or WebP, at most 5 MB). */
  photo?: ProposalPhoto;
  /** The person says they have spoken at ZurichJS before. */
  returning?: boolean;
  /** The person has not given a talk before: organisers offer help preparing. */
  firstTalk?: boolean;
  /** Sent with the CFP bot in Slack: their Slack member ID, kept only in the review notes. */
  slackUserId?: string;
  /** A fixed Sanity id: sending the same proposal again stores nothing new. */
  documentId?: string;
}

/** Seam for talk proposals. Today: Sanity `talkSubmission`. Later: Sane (docs/domains/events/specs/sane-ticketing.md). */
export interface ProposalPhoto {
  bytes: Uint8Array;
  name: string;
  type: string;
}
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export interface TalkProposalSink {
  submit(p: TalkProposal): Promise<{ id: string }>;
}

// Lightning 10 and full talks 20 minutes (owner, 4th November 2026).
const FORMAT_MINUTES: Record<string, number> = { lightning: 10, 'lightning talk': 10, standard: 20, 'standard talk': 20, full: 20, 'full talk': 20, talk: 20 };
const minutesFor = (format: string) => FORMAT_MINUTES[format.trim().toLowerCase()] ?? 20;
const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 80);

/**
 * A profile link as an absolute https URL (the speaker schema's url fields).
 * Accepts a full link, a link without "https://" or a handle ("ada", "@ada"),
 * as production did for GitHub and X.
 */
export function profileUrl(v: string | undefined, base: string): string | undefined {
  const s = v?.trim();
  if (!s) return undefined;
  const raw = /^https?:\/\//i.test(s) ? s : /^([\w-]+\.)+[a-z]{2,}(\/|$)/i.test(s) ? `https://${s}` : /^@?[\w.-]+$/.test(s) ? `${base}${s.replace(/^@/, '')}` : '';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
    u.protocol = 'https:';
    return u.toString();
  } catch {
    return undefined;
  }
}

/** The profile fields of a proposal, as speaker document fields (empty ones left out). */
/** A Bluesky handle (@name.bsky.social, or a custom domain) or a bsky.app link, as a profile URL. */
export function blueskyUrl(v: string | undefined): string | undefined {
  const s = v?.trim();
  if (!s) return undefined;
  if (/^(https?:\/\/)?(www\.)?bsky\.app\//i.test(s)) return profileUrl(s, 'https://bsky.app/profile/');
  const handle = s.replace(/^@/, '');
  return /^([a-z0-9-]+\.)+[a-z]{2,}$/i.test(handle) ? `https://bsky.app/profile/${handle.toLowerCase()}` : undefined;
}

type SpeakerFieldValues = { title?: string; company?: string; bio?: string; linkedin?: string; github?: string; twitter?: string; bluesky?: string; website?: string };

/** The profile fields of a proposal, as speaker document fields (same names as the Sanity speaker; empty ones left out). */
export function speakerFields(p: TalkProposal): SpeakerFieldValues {
  const out: SpeakerFieldValues = {
    title: p.jobTitle?.trim() || undefined,
    company: p.company?.trim() || undefined,
    bio: p.bio?.trim() || undefined,
    linkedin: profileUrl(p.linkedin, 'https://www.linkedin.com/in/'),
    github: profileUrl(p.github, 'https://github.com/'),
    twitter: profileUrl(p.twitter, 'https://x.com/'),
    bluesky: blueskyUrl(p.bluesky),
    website: profileUrl(p.website, 'https://'),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v));
}

/** Notes for the organisers on the submission (the Studio's internal "Review Notes"). */
function reviewNotes(p: TalkProposal, matched: boolean): string | undefined {
  const lines: string[] = [];
  if (p.slackUserId) lines.push(`Submitted via Slack by <@${p.slackUserId}>`);
  if (p.firstTalk) lines.push('First talk: offer help preparing.');
  if (p.returning && !matched) lines.push('Says they have spoken at ZurichJS before, but no speaker has this email. Check for a duplicate speaker.');
  const f = speakerFields(p);
  if (matched && Object.keys(f).length) {
    lines.push('Profile details sent with this proposal. The speaker page was NOT changed: update it, or send a profile link (pnpm speaker-link).');
    for (const [k, v] of Object.entries(f)) lines.push(`${k === 'title' ? 'job title' : k}: ${v}`);
  }
  return lines.length ? lines.join('\n') : undefined;
}

/** Write token. SANITY_TOKEN is the production site's existing variable (one token for reads and writes). */
const sanityWriteToken = (env: Env) => env.SANITY_WRITE_TOKEN || env.SANITY_TOKEN || undefined;

/**
 * Writing to the `production` dataset is refused unless SANITY_ALLOW_PRODUCTION_WRITES=1, which is set
 * by hand for the production deploy only (Netlify, production context). A laptop, a deploy preview or
 * a branch deploy that holds a write token therefore cannot change production content. Any other
 * dataset is always writable. The same rule is in packages/agent/src/store.ts for the Slack agent.
 */
export const sanityWritesAllowed = (env: Env): boolean => (env.SANITY_DATASET ?? 'production') !== 'production' || env.SANITY_ALLOW_PRODUCTION_WRITES === '1';

export const sanityWriteClient = (env: Env): SanityClient | null => {
  if (!sanityWriteToken(env)) return null;
  if (!sanityWritesAllowed(env)) {
    console.warn('[sanity] writes to the production dataset are off here (SANITY_ALLOW_PRODUCTION_WRITES is not 1): nothing is stored in Sanity');
    return null;
  }
  return createClient({
    projectId: env.SANITY_PROJECT_ID ?? 'viqjrovw',
    dataset: env.SANITY_DATASET ?? 'production',
    apiVersion: '2026-10-01',
    token: sanityWriteToken(env),
    useCdn: false,
  });
};

/**
 * Same documents as the production /api/submit-talk: a speaker (matched by
 * email) and a pending talkSubmission. Unlike production, this public form
 * never patches an existing speaker's page: what they sent goes into the
 * submission's review notes, and the page changes through their private
 * profile link or an organiser.
 */
export const sanityTalkProposals = (client: SanityClient, now = () => new Date()): TalkProposalSink => ({
  async submit(p) {
    const existing = await client.fetch<string | null>(`*[_type == "speaker" && lower(email) == lower($email)][0]._id`, { email: p.email });
    const asset = p.photo ? await client.assets.upload('image', Buffer.from(p.photo.bytes), { filename: p.photo.name, contentType: p.photo.type }) : undefined;
    const speakerId =
      existing ??
      (
        await client.create({
          _type: 'speaker',
          id: { _type: 'slug', current: `${slug(p.name)}-${now().getTime().toString(36)}` },
          name: p.name,
          email: p.email,
          bio: '',
          ...speakerFields(p),
          ...(asset ? { image: { _type: 'image', asset: { _type: 'reference', _ref: asset._id } } } : {}),
          isVisible: false,
        })
      )._id;
    // An existing speaker's page never changes from this public form: their new photo waits in the notes.
    const notes =
      [reviewNotes(p, !!existing), existing && asset ? `New photo sent with this proposal (not on the speaker page yet): ${asset.url}` : undefined].filter(Boolean).join('\n') ||
      undefined;
    const submission = {
      _type: 'talkSubmission',
      id: { _type: 'slug', current: `${slug(p.title)}-${now().getTime().toString(36)}` },
      title: p.title,
      description: p.abstract ?? '',
      durationMinutes: minutesFor(p.format),
      level: p.level,
      tags: p.topics ?? [],
      speakers: [{ _type: 'reference', _ref: speakerId, _key: speakerId.slice(0, 12) }],
      status: 'pending',
      firstTalk: p.firstTalk === true,
      ...(notes ? { reviewNotes: notes } : {}),
      submittedAt: now().toISOString(),
    };
    const doc = p.documentId ? await client.createIfNotExists({ _id: p.documentId, ...submission }) : await client.create(submission);
    return { id: doc._id };
  },
});

/* ------------------------------------------------------------------ messages */

const RESEND_EMAILS = 'https://api.resend.com/emails';

/**
 * Local development sends every email to Mailpit (https://mailpit.axllent.org) instead of Resend:
 * MAILPIT_URL is its web address (the Docker setup's `http://mail:8025`), and the mail shows in its inbox.
 * Ignored when CONTEXT=production, so production always uses Resend. No Resend key is needed for Mailpit.
 */
export function mailpitSendUrl(env: Env): string | undefined {
  const base = env.MAILPIT_URL?.trim().replace(/\/+$/, '');
  if (!base || env.CONTEXT === 'production' || !/^https?:\/\/[^\s/]+$/.test(base)) return undefined;
  return `${base}/api/v1/send`;
}

/** "ZurichJS <hello@zurichjs.com>" → { Name: 'ZurichJS', Email: 'hello@zurichjs.com' }. */
const address = (a: string) => {
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(a);
  return m ? { Name: m[1]!.replace(/^"|"$/g, ''), Email: m[2]! } : { Name: '', Email: a.trim() };
};

interface Outgoing {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  attachments?: { filename: string; content: Uint8Array }[];
  idempotencyKey?: string;
}

/** One email to Resend, or to Mailpit when MAILPIT_URL is set outside production. */
async function deliver(env: Env, m: Outgoing, opts: { fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<void> {
  const doFetch = opts.fetch ?? fetch;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
  const files = m.attachments?.map((a) => ({ filename: a.filename, content: Buffer.from(a.content).toString('base64') }));
  const mailpit = mailpitSendUrl(env);
  if (mailpit) {
    const res = await doFetch(mailpit, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        From: address(m.from),
        To: m.to.map(address),
        ...(m.replyTo ? { ReplyTo: [address(m.replyTo)] } : {}),
        Subject: m.subject,
        Text: m.text,
        ...(m.html ? { HTML: m.html } : {}),
        ...(files?.length ? { Attachments: files.map((f) => ({ Filename: f.filename, Content: f.content })) } : {}),
        // Mailpit has no idempotency; the key is shown as a header so retries are easy to spot.
        ...(m.idempotencyKey ? { Headers: { 'X-Idempotency-Key': m.idempotencyKey.slice(0, 256) } } : {}),
      }),
      signal,
    });
    if (!res.ok) throw new Error(`Mailpit ${res.status}`);
    return;
  }
  const res = await doFetch(RESEND_EMAILS, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      'content-type': 'application/json',
      ...(m.idempotencyKey ? { 'idempotency-key': m.idempotencyKey.slice(0, 256) } : {}),
    },
    body: JSON.stringify({
      from: m.from,
      to: m.to,
      subject: m.subject,
      ...(m.html ? { html: m.html } : {}),
      text: m.text,
      ...(m.replyTo ? { reply_to: m.replyTo } : {}),
      ...(files?.length ? { attachments: files } : {}),
    }),
    signal,
  });
  if (!res.ok) throw new Error(`Resend ${res.status}`);
}

export const canSendEmail = (env: Env) => Boolean(env.RESEND_API_KEY || mailpitSendUrl(env));

/**
 * An email to the organisers (FORMS_TO, default hello@zurichjs.com) in the ZurichJS email layout
 * (owner, 10th November 2026), with a plain-text part; replies go to `replyTo`. Pass `notice`
 * for a laid-out email; otherwise the "Label: value" text is laid out as details.
 */
export async function sendEmail(
  env: Env,
  subject: string,
  text: string,
  replyTo?: string,
  log: Log = console.log,
  opts: { fetch?: typeof fetch; idempotencyKey?: string; notice?: BoardNoticeProps } = {},
): Promise<void> {
  if (!canSendEmail(env)) return log(`[forms] RESEND_API_KEY missing; email not sent: ${subject}`);
  const email = renderEmail('board-notice', opts.notice ?? boardNoticeFromText(subject, text, replyTo));
  await deliver(
    env,
    {
      from: env.FORMS_FROM ?? 'ZurichJS website <website@zurichjs.com>',
      to: [env.FORMS_TO ?? 'hello@zurichjs.com'],
      subject,
      html: email.html,
      text: opts.notice ? email.text : text,
      replyTo,
      idempotencyKey: opts.idempotencyKey,
    },
    opts,
  );
}

export interface MemberEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** E.g. the certificate PDF. */
  attachments?: { filename: string; content: Uint8Array }[];
  /** Where replies go when not the sender (talk-scheduled emails: FORMS_TO, default hello@zurichjs.com). */
  replyTo?: string;
}

/**
 * Sends one email to a member (rendered by @zurichjs/emails) through Resend, or Mailpit locally.
 * From MEMBERSHIP_FROM (default hello@zurichjs.com, so replies reach the
 * organisers). `idempotencyKey` makes a retried send a no-op at Resend (24 h).
 * Without RESEND_API_KEY (and no Mailpit) it logs a stub line, with the address masked.
 */
export async function sendMemberEmail(
  env: Env,
  email: MemberEmail,
  opts: { idempotencyKey?: string; log?: Log; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<{ sent: boolean }> {
  const log = opts.log ?? console.log;
  if (!canSendEmail(env)) {
    log(`[email] RESEND_API_KEY missing; not sent to ${email.to.replace(/^[^@]+/, '***')}: ${email.subject}`);
    return { sent: false };
  }
  await deliver(
    env,
    {
      from: env.MEMBERSHIP_FROM ?? 'ZurichJS <hello@zurichjs.com>',
      to: [email.to],
      subject: email.subject,
      html: email.html,
      text: email.text,
      attachments: email.attachments,
      replyTo: email.replyTo,
      idempotencyKey: opts.idempotencyKey,
    },
    opts,
  );
  return { sent: true };
}

/**
 * Where a Slack message comes from when it is not production: SLACK_ENV_LABEL, which the local Docker
 * stack sets to `local`. For deploy previews and branch deploys it is a Netlify variable scoped to
 * those contexts (netlify.toml values do not reach functions). Never set it for production; it is
 * also ignored when CONTEXT=production, where that is known.
 */
export const slackEnvLabel = (env: Env): string | undefined => (env.CONTEXT === 'production' ? undefined : env.SLACK_ENV_LABEL?.trim() || undefined);

/** `text` with the label in front (`[local] …`), or unchanged in production. */
export const withSlackEnvLabel = (env: Env, text: string): string => {
  const label = slackEnvLabel(env);
  return label ? `\`[${label}]\` ${text}` : text;
};

/**
 * Posts to Slack through an incoming webhook (SLACK_WEBHOOK_URL) or, as the production site
 * already does, through the bot API (SLACK_BOT_TOKEN + SLACK_DEFAULT_CHANNEL). `sent` is false
 * when neither is configured (a log line instead); a failed post throws.
 * Outside production the message starts with its origin (withSlackEnvLabel).
 */
export async function postSlack(env: Env, message: string, log: Log = console.log, fetchImpl: typeof fetch = fetch): Promise<{ sent: boolean }> {
  const text = withSlackEnvLabel(env, message);
  if (env.SLACK_WEBHOOK_URL) {
    const res = await fetchImpl(env.SLACK_WEBHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
    if (!res.ok) throw new Error(`Slack ${res.status}`);
    return { sent: true };
  }
  if (env.SLACK_BOT_TOKEN && env.SLACK_DEFAULT_CHANNEL) {
    const res = await fetchImpl('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.SLACK_BOT_TOKEN}`, 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ channel: env.SLACK_DEFAULT_CHANNEL, text, mrkdwn: true }),
    });
    // The bot API answers 200 with { ok: false, error } on failure.
    const body = (await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))) as { ok?: boolean; error?: string };
    if (!res.ok || !body.ok) throw new Error(`Slack ${body.error ?? res.status}`);
    return { sent: true };
  }
  log(`[forms] SLACK_WEBHOOK_URL (or SLACK_BOT_TOKEN + SLACK_DEFAULT_CHANNEL) missing; Slack message not sent: ${text.split('\n')[0]}`);
  return { sent: false };
}

const summary = (data: Record<string, unknown>) =>
  Object.entries(data)
    .filter(([k, v]) => v !== undefined && v !== '' && k !== 'website_url')
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join('\n');

/**
 * The organisers' copy of a volunteer application, in the order production's
 * /api/submit-volunteer sent it. Every field the form collects is in it.
 */
export function volunteerMessage(d: Record<string, unknown>): { subject: string; text: string } {
  const availability = VOLUNTEER_AVAILABILITY[d.availability as keyof typeof VOLUNTEER_AVAILABILITY] ?? String(d.availability);
  const other = d.availability === 'other' && d.availabilityOther ? `: ${String(d.availabilityOther)}` : '';
  const interests = Array.isArray(d.interests) ? d.interests.map(String).join(', ') : String(d.interests ?? '');
  const lines = [
    `Volunteer application from: ${String(d.name)}`,
    `Email: ${String(d.email)}`,
    `LinkedIn: ${String(d.linkedinProfile)}`,
    `GitHub: ${d.githubProfile ? String(d.githubProfile) : 'not given'}`,
    `Availability: ${availability}${other}`,
    `Interests: ${interests}`,
    '',
    'Why they want to volunteer:',
    String(d.message),
  ];
  return { subject: `New volunteer application from ${String(d.name)}`, text: lines.join('\n') };
}

/** The partner form's fields, labelled for organisers, in the form's order; any other field follows as is. */
const PARTNER_FIELDS: [string, string][] = [
  ['interest', 'Interested in'],
  ['org', 'Organisation'],
  ['name', 'Name'],
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['tier', 'Package'],
  ['capacity', 'Space holds'],
  ['msg', 'Message'],
  ['way', 'Way (form value)'],
];
export function partnerSummary(data: Record<string, unknown>): string {
  const known = new Set(PARTNER_FIELDS.map(([k]) => k));
  const shown = (v: unknown) => v !== undefined && v !== null && v !== '';
  const lines = PARTNER_FIELDS.filter(([k]) => shown(data[k])).map(([k, label]) => `${label}: ${String(data[k])}`);
  const rest = Object.fromEntries(Object.entries(data).filter(([k]) => !known.has(k)));
  const extra = summary(rest);
  return extra ? `${lines.join('\n')}\n${extra}` : lines.join('\n');
}

/* ------------------------------------------------------------------ dispatcher */

export interface ForwardDeps {
  env: Env;
  sanity?: SanityClient | null;
  proposals?: TalkProposalSink;
  log?: Log;
  now?: () => Date;
  /** A photo sent with a talk proposal (multipart request). */
  photo?: ProposalPhoto;
  /**
   * A talk proposal from the CFP bot in Slack (packages/agent/src/cfp). Set by our code from the
   * verified Slack payload, never from form data, so the public form cannot claim it.
   */
  via?: { slackUserId: string; draftId?: string };
  /** Who sent it, hashed before storing; used to refuse a second rating of the same talk. */
  client?: { ip?: string; headers?: Record<string, string | undefined> };
}

const flag = (v: unknown) => v === true || v === 'true' || v === 'on';
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Same hashes as the old site's /api/feedback, so earlier ratings still count for duplicate checks. */
export function clientHashes(client: ForwardDeps['client'] = {}) {
  const h = client.headers ?? {};
  return {
    ipHash: sha256(client.ip ?? ''),
    browserFingerprint: sha256(
      JSON.stringify({ userAgent: h['user-agent'] ?? '', accept: h.accept ?? '', acceptLanguage: h['accept-language'] ?? '', acceptEncoding: h['accept-encoding'] ?? '' }),
    ),
  };
}

/** A form that was understood but cannot be accepted (duplicate rating, unknown talk). Maps to 409 or 400. */
export class FormRejected extends Error {
  // A plain field, not a constructor parameter property: Node runs this package's .ts as-is in the
  // local functions runtime (type stripping only), and parameter properties are not strippable.
  readonly status: 400 | 409;
  constructor(message: string, status: 400 | 409) {
    super(message);
    this.status = status;
  }
}

/** Sends a validated form to its destinations. Throws only when a configured channel fails. */
export async function forwardForm<K extends FormKind>(kind: K, data: FormData<K>, deps: ForwardDeps): Promise<FormResult> {
  const { env, log = console.log, now = () => new Date() } = deps;
  const sanity = deps.sanity === undefined ? sanityWriteClient(env) : deps.sanity;
  const d = data as Record<string, unknown>;
  const id = `${kind}_${now().getTime().toString(36)}`;

  switch (kind) {
    case 'cfp': {
      const sink = deps.proposals ?? (sanity ? sanityTalkProposals(sanity, now) : undefined);
      const proposal: TalkProposal = {
        name: String(d.name),
        email: String(d.email),
        title: String(d.title),
        format: String(d.format),
        abstract: d.abstract as string | undefined,
        level: d.level as string | undefined,
        topics: Array.isArray(d.topics) ? d.topics.map(String) : undefined,
        target: d.target as string | undefined,
        jobTitle: d.jobTitle as string | undefined,
        bio: d.bio as string | undefined,
        linkedin: d.linkedin as string | undefined,
        github: d.github as string | undefined,
        twitter: d.twitter as string | undefined,
        bluesky: d.bluesky as string | undefined,
        company: d.company as string | undefined,
        website: d.website as string | undefined,
        ...(deps.photo ? { photo: deps.photo } : {}),
        returning: flag(d.returning),
        firstTalk: flag(d.firstTalk),
        ...(deps.via && /^[UW][A-Z0-9]{2,30}$/.test(deps.via.slackUserId) ? { slackUserId: deps.via.slackUserId } : {}),
        ...(deps.via?.draftId ? { documentId: `cfp-${deps.via.draftId}` } : {}),
      };
      const saved = sink ? await sink.submit(proposal) : (log('[forms] SANITY_WRITE_TOKEN missing; talk proposal not stored'), { id });
      const facts = [`${minutesFor(proposal.format)} min`, proposal.level, proposal.topics?.join(', ')].filter(Boolean).join(', ');
      await postSlack(
        env,
        `New talk proposal${proposal.slackUserId ? ' via Slack' : ''}: “${proposal.title}” by ${proposal.name} (${facts})${proposal.returning ? ', has spoken at ZurichJS before' : ''}${proposal.firstTalk ? ', their first talk: offer help preparing' : ''}${proposal.photo ? ', with a photo' : ''}`,
        log,
      ).catch((err: Error) => {
        // Stored already: an error here would make the speaker send it again.
        if (!sink) throw err;
        log(`[forms] talk proposal ${saved.id} is stored, but Slack was not told: ${err.message}`);
      });
      return { ok: true, id: saved.id };
    }
    case 'partners': {
      const subject = `Partner inquiry (${String(d.interest ?? d.way)}) from ${String(d.org)}`;
      const body = partnerSummary(d);
      await Promise.all([sendEmail(env, subject, body, String(d.email), log), postSlack(env, `${subject}\n${body}`, log)]);
      return { ok: true, id };
    }
    case 'contact': {
      const subject = `Contact: ${String(d.topic)} from ${String(d.name)}`;
      await Promise.all([sendEmail(env, subject, summary(d), String(d.email), log), postSlack(env, `${subject}\n${summary(d)}`, log)]);
      return { ok: true, id };
    }
    case 'volunteer': {
      // Production kept no Sanity record for volunteers (notification only), so neither does V2.
      const { subject, text } = volunteerMessage(d);
      await Promise.all([sendEmail(env, subject, text, String(d.email), log), postSlack(env, `${subject}\n${text}`, log)]);
      return { ok: true, id };
    }
    case 'feedback': {
      if (!sanity) {
        log('[forms] SANITY_WRITE_TOKEN missing; evening feedback not stored');
        return { ok: true, id };
      }
      const doc = await sanity.create({
        _type: 'comprehensiveFeedback',
        event: { _type: 'reference', _ref: String(d.eventId) },
        eventId: String(d.eventId),
        eventType: 'meetup',
        overallRating: Number(d.overall),
        // V2 questions (apps/web feedback form) → comprehensiveFeedback fields.
        moreOf: d.more,
        improvements: d.less,
        futureTopics: d.next,
        arrivalIssues: d.first,
        describeToFriend: d.friend,
        quoteConsent: d.quote === true || d.quote === 'yes',
        // Only kept when quoting is allowed.
        quoteName: (d.quote === true || d.quote === 'yes') && typeof d.quoteName === 'string' && d.quoteName.trim() ? d.quoteName.trim().slice(0, 60) : undefined,
        email: d.email || undefined,
        submittedAt: now().toISOString(),
      });
      return { ok: true, id: doc._id };
    }
    case 'rating': {
      // One rating per person per speaker per talk. The talk is a document id;
      // the speaker arrives as their public ID and is resolved to a document.
      const talkId = String(d.talkId ?? (d.target !== 'evening' ? String(d.target).split(':')[0] : ''));
      const speakerSlug = d.speakerId ? String(d.speakerId) : '';
      if (!talkId) throw new FormRejected('Choose a talk to rate.', 400);
      if (!sanity) {
        log(`[forms] SANITY_WRITE_TOKEN missing; rating for talk ${talkId}${speakerSlug ? ` / ${speakerSlug}` : ''} not stored`);
        return { ok: true, id };
      }
      const eventId = String(d.eventId);
      const found = await sanity.fetch<{ event?: string; talk?: string; inEvent?: boolean; speaker?: string; speakers?: string[] }>(
        `{
          "event": *[_id == $eventId][0]._id,
          "talk": *[_id == $talkId][0]._id,
          "inEvent": count(*[_id == $eventId && ($talkId in talks[]._ref || $talkId in agenda[].talk._ref || $talkId in recap.talks[].talk._ref)]) > 0,
          "speaker": *[_type == "speaker" && id.current in $speakerSlugs][0]._id,
          "speakers": *[_id == $talkId][0].speakers[]._ref
        }`,
        // The site trims speaker IDs; a few stored IDs still carry stray spaces (Studio scripts/clean-speaker-slugs.ts).
        { eventId, talkId, speakerSlugs: speakerSlug ? [speakerSlug, ` ${speakerSlug}`, `${speakerSlug} `] : [] },
      );
      if (!found.event || !found.talk || !found.inEvent) throw new FormRejected('We couldn’t find that talk for this event. Reload the page and try again.', 400);
      // A talk with one speaker may be rated without naming them.
      const speaker = found.speaker ?? (found.speakers?.length === 1 ? found.speakers[0] : undefined);
      if (!speaker || !(found.speakers ?? []).includes(speaker)) throw new FormRejected('We couldn’t find that speaker for this talk. Reload the page and try again.', 400);
      const { ipHash, browserFingerprint } = clientHashes(deps.client);
      const dup = await sanity.fetch<string | null>(
        `*[_type == "feedback" && event._ref == $eventId && talk._ref == $talkId && speaker._ref == $speaker && (ipHash == $ipHash || browserFingerprint == $browserFingerprint)][0]._id`,
        { eventId, talkId, speaker, ipHash, browserFingerprint },
      );
      if (dup) throw new FormRejected('You already rated this talk. Thanks!', 409);
      const doc = await sanity.create({
        _type: 'feedback',
        event: { _type: 'reference', _ref: eventId },
        talk: { _type: 'reference', _ref: talkId },
        speaker: { _type: 'reference', _ref: speaker },
        rating: Number(d.stars),
        comment: typeof d.note === 'string' ? d.note.slice(0, 2000) : '',
        submittedAt: now().toISOString(),
        ipHash,
        browserFingerprint,
      });
      return { ok: true, id: doc._id };
    }
    default:
      return { ok: false, error: 'Unknown form' };
  }
}
