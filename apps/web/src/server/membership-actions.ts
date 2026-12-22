/**
 * Two things the membership approvers do from Slack (owner, 22nd December 2026): remind a member who
 * pays by cash or bank transfer to set up automatic payment, and delete a sign-up that never paid.
 * The agent only offers them (membership-agent.ts). A card shows who it is about, the button asks to
 * confirm, and this code, not the model, checks the member again and does it.
 */
import { renderEmail } from '@zurichjs/emails';
import { sendMemberEmail } from '@zurichjs/integrations';
import { MemberNotFound, TransitionError, label, type Member, type MemberStore } from '@zurichjs/membership';
import { lastDay, longDate, zurichDay } from './dates.ts';
import type { Env } from './http.ts';
import { AlreadySubscribed, assertNoSubscription, chargesAtOnce, expireOpenCheckouts } from './membership-stripe.ts';
import { membershipProps } from './membership.ts';
import { approvers, membershipChannel, who, type MembershipSlack, type SlackBlock } from './membership-slack.ts';

export const SEND_REMINDER = 'member_send_reminder';
export const DELETE_PENDING = 'member_delete_pending';
export const isMemberAction = (id: string) => id === SEND_REMINDER || id === DELETE_PENDING;
const REMINDED = 'payment_reminder_sent';

export type MemberAction = 'remind' | 'delete';

/** Why this cannot be done for this member, or null when it can. Without personal data: the model reads it. */
export function whyNot(action: MemberAction, m: Member): string | null {
  if (action === 'remind')
    return m.status === 'imported_manual' && m.paymentMode === 'manual' ? null : `Only a member who pays by cash or bank transfer can be reminded; this one is ${label(m.status)}.`;
  return m.status === 'pending' && !m.joinedAt && !m.paidUntil && !m.stripeSubscriptionId
    ? null
    : `Only a pending sign-up that never paid can be deleted; this one is ${label(m.status)}.`;
}

const reminderEmail = (m: Member, origin: string, now: Date) =>
  renderEmail('automatic-payment-reminder', {
    ...membershipProps(m, origin),
    paidThrough: longDate(lastDay(m.paidUntil!)),
    firstPayment: chargesAtOnce(m.paidUntil, now) ? null : longDate(m.paidUntil!),
  });

/** One card per offer, with its button. Slack asks to confirm before the press reaches the site. */
export function memberActionBlocks(offers: { action: MemberAction; member: Member }[], origin: string, now = new Date()): SlackBlock[] {
  return offers.flatMap(({ action, member: m }) => {
    const name = m.name.slice(0, 100);
    const remind = action === 'remind';
    const text = remind
      ? `*Remind to set up automatic payment*\n${who(m)}, paid until ${longDate(lastDay(m.paidUntil!))}\n*Subject:* ${reminderEmail(m, origin, now).subject}`
      : `*Delete this sign-up*\n${who(m)}, ${label(m.status)}, signed up on ${longDate(m.createdAt)}`;
    return [
      { type: 'section', text: { type: 'mrkdwn', text } },
      {
        type: 'actions',
        block_id: `member_${action}_${m.id}`,
        elements: [
          {
            type: 'button',
            style: remind ? 'primary' : 'danger',
            action_id: remind ? SEND_REMINDER : DELETE_PENDING,
            value: m.id,
            text: { type: 'plain_text', text: remind ? 'Send reminder' : 'Delete sign-up' },
            confirm: {
              title: { type: 'plain_text', text: remind ? 'Send this reminder?' : 'Delete this sign-up?' },
              text: {
                type: 'plain_text',
                text: remind
                  ? `${name} gets an email asking to set up automatic payment.`
                  : `The record and sign-in of ${name} are deleted for good, and an open payment page stops working. They are not emailed.`,
              },
              confirm: { type: 'plain_text', text: remind ? 'Send' : 'Delete' },
              deny: { type: 'plain_text', text: 'Cancel' },
              ...(remind ? {} : { style: 'danger' }),
            },
          },
        ],
      },
    ];
  });
}

export interface ActionDeps {
  env: Env;
  store: MemberStore;
  slack: MembershipSlack;
  origin: string;
  fetch?: typeof fetch;
  log?: (m: string) => void;
  now?: () => Date;
}

type Result = 'sent' | 'already_sent' | 'not_sent' | 'deleted' | 'has_payment' | 'not_possible' | 'not_found' | 'not_allowed';

/** A confirmed press. Expected cases are answered in the thread; a failure before anything changed is thrown. */
export async function handleMemberAction(click: { action: string; memberId: string; user: string; channel: string; threadTs: string }, deps: ActionDeps): Promise<Result> {
  const { env, store, slack } = deps;
  const log = deps.log ?? console.log;
  if (![membershipChannel(env), env.SLACK_AGENT_CHANNEL_ID].includes(click.channel) || !isMemberAction(click.action)) return 'not_allowed';
  if (!approvers(env).has(click.user)) {
    await slack.ephemeral(click.channel, click.user, 'Only the membership approvers can do this (SLACK_MEMBERSHIP_APPROVER_IDS).');
    return 'not_allowed';
  }
  // Never thrown: the caller would say that nothing changed, after it did.
  const answer = async (result: Result, text: string) => {
    await slack.reply(click.channel, click.threadTs, text).catch((e: Error) => log(`[membership] outcome (${result}) not posted: ${e.message}`));
    return result;
  };
  const gone = () => answer('not_found', 'That sign-up or member no longer exists. Nothing changed.');
  const m = await store.get(click.memberId);
  if (!m) return gone();
  const action = click.action === SEND_REMINDER ? 'remind' : 'delete';
  const refusal = whyNot(action, m);
  if (refusal) return answer('not_possible', `${refusal} Nothing changed.`);

  if (action === 'remind') {
    const now = deps.now?.() ?? new Date();
    const today = zurichDay(now);
    if ((await store.events(m.id)).some((e) => e.type === REMINDED && zurichDay(new Date(e.at)) === today))
      return answer('already_sent', `${who(m)} was already reminded today. No second email was sent.`);
    const { sent } = await sendMemberEmail(
      env,
      { to: m.email, ...reminderEmail(m, deps.origin, now) },
      { idempotencyKey: `member-automatic-reminder:${m.id}:${today}`, log, fetch: deps.fetch },
    );
    if (!sent) return answer('not_sent', 'Email is not set up here (RESEND_API_KEY). No reminder was sent.');
    await store.logEvent(m.id, REMINDED, { kind: 'board', id: click.user }, {}).catch((e: Error) => log(`[membership] reminder to ${m.id} not logged: ${e.message}`));
    return answer('sent', `:envelope: <@${click.user}> reminded ${who(m)} to set up automatic payment.`);
  }

  try {
    await store.transaction(async (tx) => {
      // Locked from here: no new payment page can start, and a payment that arrives waits.
      const current = await tx.get(m.id);
      if (!current) throw new MemberNotFound(m.id);
      if (current.stripeCustomerId) {
        const stripe = { env, fetch: deps.fetch };
        await expireOpenCheckouts(current.stripeCustomerId, stripe);
        // After closing the pages, so one paid a moment ago is seen even before Stripe's webhook.
        await assertNoSubscription(current.stripeCustomerId, stripe);
      }
      await tx.deletePending(m.id);
    });
  } catch (cause) {
    if (cause instanceof MemberNotFound) return gone();
    if (cause instanceof AlreadySubscribed)
      return answer('has_payment', `${who(m)} has a membership subscription in Stripe, so the payment may be on its way. Nothing was deleted; check Stripe.`);
    if (cause instanceof TransitionError) return answer('not_possible', `${who(m)} has paid or was a member before, so the record is kept. Nothing was deleted.`);
    throw cause;
  }
  return answer('deleted', `:wastebasket: <@${click.user}> deleted the sign-up of ${who(m)}.${m.stripeCustomerId ? ' Their customer entry in Stripe stays.' : ''}`);
}
