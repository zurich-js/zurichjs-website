/**
 * Moving a member who pays by cash or bank transfer onto the website, from Slack. The agent offers
 * a button (membership-agent.ts); everything after it is this code, not the model:
 *
 *   1. The button opens a form: who they are, the membership, and the exact day their paid term started.
 *   2. The form is checked, and a preview shows the dates, what Stripe charges and when, any record
 *      they already have, and the email as it would be sent.
 *   3. Migrate records them through addManualMember (membership-manual.ts), like the admin area, and
 *      the outcome goes to the thread.
 *
 * Only SLACK_MEMBERSHIP_APPROVER_IDS can do any of it. The details stay in the approver's modal (Slack
 * carries them in private_metadata, in requests it signs), so nothing is stored before Migrate and
 * no email address reaches the channel or the model.
 */
import { renderEmail } from '@zurichjs/emails';
import { slackEnvLabel } from '@zurichjs/integrations';
import { LEVELS, label, levelInfo, type Member, type MemberStore } from '@zurichjs/membership';
import { CYCLES, manualTerm } from '../lib/membership.ts';
import { lastDay, longDate, zurichDay } from './dates.ts';
import type { Env } from './http.ts';
import { addManualMember, parseMemberDetails, type ManualDeps, type ManualMemberInput } from './membership-manual.ts';
import { membershipProps, termLabel } from './membership.ts';
import { approvers, esc, membershipChannel, type MembershipModals, type SlackBlock } from './membership-slack.ts';

export const OPEN_MIGRATION = 'member_migration_open';
const FORM = 'member_migration_form';
const PREVIEW = 'member_migration_preview';
export const isMigrationView = (id: string | undefined) => id === FORM || id === PREVIEW;

/** Slack gives a view submission 3 seconds, and the database may have to wake up first. */
const CHECK_MS = 2_000;
/** Slack refuses text blocks over 3000 characters. */
const MAX_TEXT = 2_900;

interface Thread {
  channel: string;
  threadTs: string;
}

/** One submitted form element: a text, a date or a choice. */
interface ViewValue {
  value?: string | null;
  selected_date?: string | null;
  selected_option?: { value: string } | null;
}

export interface ViewSubmission {
  user: string;
  callbackId: string;
  metadata: string;
  /** Slack's view.state.values: block id, then action id. */
  values: Record<string, Record<string, ViewValue>>;
}

export interface MigrationDeps extends Omit<ManualDeps, 'store' | 'slack' | 'actor'> {
  /** Opened on use: a missing database is said in the form, not thrown at Slack. */
  store: () => MemberStore;
  slack: MembershipModals;
  now?: () => Date;
}

type Answer = { response_action: 'clear' } | { response_action: 'errors'; errors: Record<string, string> } | { response_action: 'push'; view: unknown };

/** What to answer Slack now, and the work to do after answering. */
export interface SubmissionResult {
  answer: Answer;
  work?: () => Promise<void>;
}

const plain = (text: string) => ({ type: 'plain_text', text });
const section = (text: string): SlackBlock => ({ type: 'section', text: { type: 'mrkdwn', text: text.slice(0, MAX_TEXT) } });
const allowed = (env: Env, user: string, channel: string) => approvers(env).has(user) && [membershipChannel(env), env.SLACK_AGENT_CHANNEL_ID].includes(channel);

/** Under the agent's reply when someone wants to migrate a member. */
export const migrationOfferBlocks = (): SlackBlock[] => [
  {
    type: 'actions',
    block_id: 'member_migration',
    elements: [{ type: 'button', style: 'primary', action_id: OPEN_MIGRATION, value: 'open', text: plain('Open the migration form') }],
  },
];

const envNote = (env: Env): SlackBlock[] => {
  const name = slackEnvLabel(env);
  return name ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: `\`[${name}]\` not production` }] }] : [];
};

const input = (id: string, text: string, element: Record<string, unknown>, more: { hint?: string; optional?: boolean } = {}): SlackBlock => ({
  type: 'input',
  block_id: id,
  label: plain(text),
  optional: more.optional ?? false,
  ...(more.hint ? { hint: plain(more.hint) } : {}),
  element: { action_id: 'value', ...element },
});

const choice = (type: 'static_select' | 'radio_buttons', options: readonly (readonly [value: string, text: string])[], initial?: string) => {
  const all = options.map(([value, text]) => ({ value, text: plain(text) }));
  const first = all.find((o) => o.value === initial);
  return { type, options: all, ...(first ? { initial_option: first } : {}) };
};

function formView(thread: Thread, env: Env) {
  return {
    type: 'modal',
    callback_id: FORM,
    private_metadata: JSON.stringify(thread),
    title: plain('Migrate a member'),
    submit: plain('Check'),
    close: plain('Cancel'),
    blocks: [
      ...envNote(env),
      section('For someone who has paid by cash or bank transfer and is not on the website yet. Nothing is saved or sent until you have seen the preview.'),
      input(
        'kind',
        'Who is the member?',
        choice(
          'radio_buttons',
          [
            ['person', 'A person'],
            ['organisation', 'An organisation'],
          ],
          'person',
        ),
      ),
      input('name', 'Name', { type: 'plain_text_input', max_length: 200 }, { hint: 'For an organisation, the person who signs for it.' }),
      input('organisationName', 'Organisation', { type: 'plain_text_input', max_length: 200 }, { optional: true, hint: 'Only for an organisation.' }),
      input('email', 'Email', { type: 'email_text_input' }, { hint: 'They sign in with it. It is not posted in this thread.' }),
      input(
        'level',
        'Level',
        choice(
          'static_select',
          LEVELS.map((l) => [l.key, l.name] as const),
        ),
      ),
      input(
        'cycle',
        'They pay',
        choice(
          'static_select',
          CYCLES.map((c) => [c.value, c.label] as const),
        ),
      ),
      input('startDay', 'First day of the term they paid for', { type: 'datepicker' }, { hint: 'The latest term. The next page shows until when it covers them.' }),
      input('joinedAt', 'Member since', { type: 'datepicker' }, { optional: true, hint: 'Only if they joined before this term.' }),
      input('notes', 'Notes for the board', { type: 'plain_text_input', multiline: true, max_length: 500 }, { optional: true, hint: 'For example the payment reference.' }),
      input(
        'sendEmail',
        'Email them?',
        choice(
          'radio_buttons',
          [
            ['yes', 'Yes, their certificate and how to set up automatic payment'],
            ['no', 'No, only record them'],
          ],
          'yes',
        ),
      ),
    ],
  };
}

/** The button under the agent's reply. Slack's trigger lives 3 seconds, so this only checks who pressed it. */
export async function openMigration(
  click: { user: string; channel: string; threadTs: string; triggerId: string },
  deps: { env: Env; slack: MembershipModals },
): Promise<'opened' | 'not_allowed'> {
  if (!allowed(deps.env, click.user, click.channel)) {
    await deps.slack.ephemeral(click.channel, click.user, 'Only the membership approvers can migrate members (SLACK_MEMBERSHIP_APPROVER_IDS).');
    return 'not_allowed';
  }
  await deps.slack.openView(click.triggerId, formView({ channel: click.channel, threadTs: click.threadTs }, deps.env));
  return 'opened';
}

/** Checks the form. A field name is its block id, so Slack shows the error under it. */
export function parseMigration(body: Record<string, unknown>, now: Date): { ok: true; value: ManualMemberInput } | { ok: false; field: string; error: string } {
  const details = parseMemberDetails(body);
  if (!details.ok) return details;
  const day = (k: string) => (typeof body[k] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body[k]) ? body[k] : null);
  const today = zurichDay(now);
  const startDay = day('startDay');
  if (!startDay) return { ok: false, field: 'startDay', error: 'Choose the first day of the term they paid for.' };
  if (startDay > today) return { ok: false, field: 'startDay', error: 'This day is in the future. Migrate them once the term has started.' };
  const { end } = manualTerm(startDay, details.value.cycle);
  // With two days or less left, Stripe charges at once (openCheckout), and the email promises it does not.
  if (Date.parse(end) - now.getTime() <= 49 * 3_600_000)
    return {
      ok: false,
      field: 'startDay',
      error: `That term ends on ${longDate(lastDay(end))}, so nothing paid is left to move. Enter their latest paid term, or invite them to join in the admin area.`,
    };
  const joinedAt = day('joinedAt');
  if (joinedAt && joinedAt > startDay) return { ok: false, field: 'joinedAt', error: 'This is after the first day of the term.' };
  return { ok: true, value: { ...details.value, startDay, joinedAt, category: 'passive', sendEmail: body.sendEmail !== false } };
}

const formBody = (values: ViewSubmission['values']) => {
  const body: Record<string, unknown> = Object.fromEntries(
    Object.entries(values).map(([block, v]) => [block, v.value?.selected_option?.value ?? v.value?.selected_date ?? v.value?.value ?? '']),
  );
  return { ...body, sendEmail: body.sendEmail !== 'no' };
};

/** The record this would add to, or why it cannot. */
async function checkRecord(m: ManualMemberInput, store: MemberStore) {
  const existing = await store.byEmail(m.email);
  const sameName = (await store.search({ q: m.name, limit: 5 })).filter((x) => x.email !== m.email);
  if (!existing) return { existing, sameName };
  if (existing.status !== 'pending' && existing.status !== 'ended') {
    const until = existing.paidUntil ? `, paid until ${longDate(lastDay(existing.paidUntil))}` : '';
    return { blocked: { field: 'email', error: `${existing.name} is on the website already (${label(existing.status)}${until}). Change them in the admin area.` } };
  }
  const term = manualTerm(m.startDay, m.cycle);
  const issued = (await store.certificates(existing.id)).find((c) => c.periodStart === term.start && c.periodEnd === term.end);
  if (issued) return { blocked: { field: 'startDay', error: `This term is recorded already (certificate ${issued.number}).` } };
  return { existing, sameName };
}

function previewView(thread: Thread, m: ManualMemberInput, found: { existing: Member | null; sameName: Member[] }, deps: { env: Env; origin: string }) {
  const term = manualTerm(m.startDay, m.cycle);
  const props = membershipProps(m, deps.origin);
  const joined = m.joinedAt ?? found.existing?.joinedAt ?? term.start;
  const email = renderEmail('membership-ported', {
    ...props,
    term: termLabel(term.start, term.end),
    certificateNumber: 'number given when you migrate',
    nextPayment: longDate(term.end),
  });
  return {
    type: 'modal',
    callback_id: PREVIEW,
    private_metadata: JSON.stringify({ ...thread, member: m }),
    title: plain('Check and migrate'),
    submit: plain(m.sendEmail ? 'Migrate and email' : 'Migrate only'),
    close: plain('Back'),
    blocks: [
      ...envNote(deps.env),
      section(
        `*${esc(m.name)}*${m.organisationName ? ` for *${esc(m.organisationName)}*` : ''}\n${esc(m.email)}\n${levelInfo(m.level).name}, ${m.cycle}, member since ${longDate(joined)}`,
      ),
      section(
        `*Paid term:* ${termLabel(term.start, term.end)}\n*First automatic payment:* ${props.feeLabel} on ${longDate(term.end)}, only once they have set it up. Nothing is charged before.`,
      ),
      ...(m.notes ? [section(`*Notes:* ${esc(m.notes)}`)] : []),
      ...(found.existing ? [section(`:information_source: They have a record already (${label(found.existing.status)}). It is kept, and becomes this membership.`)] : []),
      ...(found.sameName.length
        ? [
            section(
              `:warning: *Same person?* Similar name on the website: ${found.sameName.map((x) => `${esc(x.name)}, ${esc(x.email)} (${label(x.status)})`).join('; ')}. If so, go back and use that email.`,
            ),
          ]
        : []),
      { type: 'divider' },
      ...(m.sendEmail
        ? [section(`*The email they get, with the certificate attached*\n*Subject:* ${esc(email.subject)}`), { type: 'section', text: plain(email.text.slice(0, MAX_TEXT)) }]
        : [section('*No email is sent.* The board writes to them.')]),
    ],
  };
}

/** Check (form) and Migrate (preview). */
export async function handleMigrationSubmission(submission: ViewSubmission, deps: MigrationDeps): Promise<SubmissionResult> {
  const meta = JSON.parse(submission.metadata) as Thread & { member?: ManualMemberInput };
  const thread: Thread = { channel: meta.channel, threadTs: meta.threadTs };
  if (!allowed(deps.env, submission.user, thread.channel)) return { answer: { response_action: 'clear' } };

  if (submission.callbackId === PREVIEW) {
    const member = meta.member!;
    return { answer: { response_action: 'clear' }, work: () => migrate(member, submission.user, thread, deps) };
  }

  const refuse = (field: string, error: string): SubmissionResult => ({ answer: { response_action: 'errors', errors: { [field]: error } } });
  const parsed = parseMigration(formBody(submission.values), deps.now?.() ?? new Date());
  if (!parsed.ok) return refuse(parsed.field, parsed.error);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const slow = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('The member database is slow to answer.')), CHECK_MS)));
    const found = await Promise.race([checkRecord(parsed.value, deps.store()), slow]);
    if (found.blocked) return refuse(found.blocked.field, found.blocked.error);
    return { answer: { response_action: 'push', view: previewView(thread, parsed.value, found, deps) } };
  } catch (cause) {
    console.error('[membership] migration check failed', cause);
    return refuse('email', 'The member database could not be checked. Press Check again in a moment.');
  } finally {
    clearTimeout(timer);
  }
}

async function migrate(member: ManualMemberInput, user: string, thread: Thread, deps: MigrationDeps) {
  const say = (text: string) => deps.slack.reply(thread.channel, thread.threadTs, text);
  const name = `*${esc(member.name)}*`;
  let r: Awaited<ReturnType<typeof addManualMember>>;
  try {
    r = await addManualMember(member, { ...deps, store: deps.store(), actor: { kind: 'board', id: user } });
  } catch (cause) {
    console.error('[membership] migration failed', cause);
    await say(`:x: ${name} could not be migrated. Try again in a minute: nobody is recorded or emailed twice.`);
    return;
  }
  if (r.result === 'exists') {
    await say(`${name} is on the website already (${label(r.member.status)}). Nothing changed.`);
    return;
  }
  const mail = !member.sendEmail
    ? 'No email was sent.'
    : r.emailed
      ? 'They were emailed how to set up automatic payment.'
      : ':warning: The email did not go out yet; the daily check tries again.';
  await say(
    `:white_check_mark: ${name} was migrated by <@${user}>: ${termLabel(r.certificate.periodStart, r.certificate.periodEnd)}, certificate ${r.certificate.number}. ${mail}`,
  );
}
