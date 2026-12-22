/**
 * Publish / Discard buttons under the agent's replies. Deterministic code, not the model:
 * only SLACK_PUBLISHER_IDS can publish, the readiness check gates it, and Discard removes only
 * the draft. Env: SLACK_SIGNING_SECRET, SLACK_AGENT_BOT_TOKEN, SLACK_AGENT_CHANNEL_ID,
 * SLACK_PUBLISHER_IDS, SANITY_AGENT_TOKEN.
 *
 * Also Confirm and Undo resignation (src/server/membership-slack.ts), on resignation cards and on
 * the member cards under the agent's replies: a Slack app has one interactivity URL, so all land
 * here. Only SLACK_MEMBERSHIP_APPROVER_IDS can press them.
 *
 * And Send reminder and Delete sign-up (src/server/membership-actions.ts), for the same approvers.
 *
 * And the form that migrates a member who pays by cash or bank transfer: its button and its two
 * views (src/server/membership-migration.ts), for the same approvers.
 *
 * Open to copy opens the text of its message in a window (packages/agent/src/copyable.ts), for anyone in the channel.
 *
 * After a Publish that put a talk proposal on a meetup, it posts a "your talk is scheduled" card per
 * talk; its Send email (SLACK_PUBLISHER_IDS only) and Not now land here too
 * (packages/agent/src/speaker-email.ts, src/server/talk-scheduled.ts; RESEND_API_KEY, JWT_SECRET).
 */
import {
  allowlist,
  copyView,
  decodeButton,
  escMrkdwn,
  handleButton,
  handleTalkEmailClick,
  isTalkEmailAction,
  OPEN_COPY,
  sanityStore,
  scheduledTalks,
  slackApi,
  talkEmailCard,
  verifySlackRequest,
} from '@zurichjs/agent';
import { siteOrigin } from '../../src/server/auth.ts';
import { sendTalkScheduledEmails } from '../../src/server/talk-scheduled.ts';
import { memberStore } from '../../src/server/membership-db.ts';
import { handleMemberAction, isMemberAction } from '../../src/server/membership-actions.ts';
import { handleMigrationSubmission, isMigrationView, OPEN_MIGRATION, openMigration, type ViewSubmission } from '../../src/server/membership-migration.ts';
import { handleMembershipClick, isMembershipAction, membershipSlack, parseMemberButton } from '../../src/server/membership-slack.ts';

interface Payload {
  type: string;
  user: { id: string };
  channel?: { id: string };
  message?: { ts: string; thread_ts?: string; blocks?: unknown[] };
  trigger_id?: string;
  actions?: { action_id: string; value: string }[];
  view?: { callback_id: string; private_metadata: string; state: { values: ViewSubmission['values'] } };
}

export default async (req: Request, context: { waitUntil?: (p: Promise<unknown>) => void }) => {
  const raw = await req.text();
  if (!(await verifySlackRequest(req.headers, raw, process.env.SLACK_SIGNING_SECRET))) return new Response('Invalid signature', { status: 401 });
  const payload = JSON.parse(new URLSearchParams(raw).get('payload') ?? '{}') as Payload;
  if (payload.type === 'view_submission' && payload.view && isMigrationView(payload.view.callback_id)) return migrationSubmission(payload.user.id, payload.view, context);
  const action = payload.actions?.[0];
  if (payload.type === 'block_actions' && action?.action_id === OPEN_MIGRATION && payload.channel && payload.message && payload.trigger_id) {
    const env = process.env;
    const click = { user: payload.user.id, channel: payload.channel.id, threadTs: payload.message.thread_ts ?? payload.message.ts, triggerId: payload.trigger_id };
    const open = openMigration(click, { env, slack: membershipSlack(env) }).then(
      (result) => console.log(`[membership] migration form for ${click.user}: ${result}`),
      (err) => console.error('[membership] migration form not opened', err),
    );
    if (context?.waitUntil) context.waitUntil(open);
    else await open;
    return new Response(null, { status: 200 });
  }
  if (payload.type === 'block_actions' && action && (isMembershipAction(action.action_id) || isMemberAction(action.action_id)) && payload.channel && payload.message) {
    const env = process.env;
    const { memberId, fromAgent } = parseMemberButton(action.value);
    const click = {
      action: action.action_id,
      memberId,
      fromAgent,
      user: payload.user.id,
      channel: payload.channel.id,
      ts: payload.message.ts,
      threadTs: payload.message.thread_ts ?? payload.message.ts,
    };
    const review = (async () => {
      try {
        const deps = { env, store: memberStore(env), slack: membershipSlack(env), origin: siteOrigin(env) };
        const result = isMemberAction(click.action) ? await handleMemberAction(click, deps) : await handleMembershipClick(click, deps);
        console.log(`[membership] ${click.action} on ${click.memberId} by ${click.user}: ${result}`);
      } catch (err) {
        console.error('[membership] review click failed', err);
        await membershipSlack(env)
          .ephemeral(click.channel, click.user, `That did not finish (${escMrkdwn((err as Error).message)}). Look the member up before you try again.`)
          .catch(() => undefined);
      }
    })();
    if (context?.waitUntil) context.waitUntil(review);
    else await review;
    return new Response(null, { status: 200 });
  }
  if (payload.type !== 'block_actions' || !action || payload.channel?.id !== process.env.SLACK_AGENT_CHANNEL_ID) return new Response(null, { status: 200 });
  if (action.action_id === OPEN_COPY) {
    const view = copyView(payload.message?.blocks);
    if (!view || !payload.trigger_id) return new Response(null, { status: 200 });
    const open = membershipSlack(process.env)
      .openView(payload.trigger_id, view)
      .catch((err) => console.error('[slack-interactivity] copy window not opened', err));
    if (context?.waitUntil) context.waitUntil(open);
    else await open;
    return new Response(null, { status: 200 });
  }
  if (isTalkEmailAction(action.action_id)) {
    const work = talkEmailClick(payload, action);
    if (context?.waitUntil) context.waitUntil(work);
    else await work;
    return new Response(null, { status: 200 });
  }
  const button = action.action_id;
  if (button !== 'publish' && button !== 'discard') return new Response(null, { status: 200 });

  const work = (async () => {
    const env = process.env;
    const slack = slackApi(env);
    const threadTs = payload.message?.thread_ts ?? payload.message?.ts ?? '';
    const say = (text: string, blocks?: unknown[]) =>
      slack.post(payload.channel!.id, threadTs, text, blocks).catch((err: Error) => console.error(`[slack-interactivity] not posted (${text}): ${err.message}`));
    try {
      const store = sanityStore(env);
      const result = await handleButton(button, decodeButton(action.value), payload.user.id, allowlist(env.SLACK_PUBLISHER_IDS), store);
      await say(result.message);
      // A talk proposal now on a meetup: offer to tell the speaker (deterministic, from the published documents).
      if (result.published?.length) {
        const talks = await scheduledTalks(result.published, store).catch((err: Error) => {
          console.error('[slack-interactivity] could not check for scheduled talks', err);
          return [];
        });
        for (const t of talks) {
          const card = talkEmailCard(t);
          await say(card.text, card.blocks);
        }
      }
    } catch (err) {
      console.error('[slack-interactivity] failed', err);
      await say(`Sorry, that did not work (${escMrkdwn((err as Error).message)}). Press the button again in a minute: it carries on with the drafts that are left.`);
    }
  })();
  // Slack wants an answer within 3 seconds; finish the work after responding.
  if (context?.waitUntil) context.waitUntil(work);
  else await work;
  return new Response(null, { status: 200 });
};

/** The migration form and its preview: Slack shows the answer in the modal, and migrating goes on after it. */
async function migrationSubmission(user: string, view: NonNullable<Payload['view']>, context: { waitUntil?: (p: Promise<unknown>) => void }) {
  const env = process.env;
  const { answer, work } = await handleMigrationSubmission(
    { user, callbackId: view.callback_id, metadata: view.private_metadata, values: view.state.values },
    { env, store: () => memberStore(env), slack: membershipSlack(env), origin: siteOrigin(env) },
  );
  const done = work?.().catch((err) => console.error('[membership] migration outcome not posted', err));
  if (done && context?.waitUntil) context.waitUntil(done);
  else await done;
  return Response.json(answer);
}

/** Send email / Not now on a "your talk is scheduled" card: rewrites the card, or says why not in the thread. */
async function talkEmailClick(payload: Payload, action: { action_id: string; value: string }) {
  const env = process.env;
  const slack = slackApi(env);
  const channel = payload.channel!.id;
  const ts = payload.message?.ts ?? '';
  const threadTs = payload.message?.thread_ts ?? ts;
  try {
    const origin = siteOrigin(env);
    const result = await handleTalkEmailClick({
      action: action.action_id,
      value: action.value,
      user: payload.user.id,
      publishers: allowlist(env.SLACK_PUBLISHER_IDS),
      store: sanityStore(env),
      send: (t, speakers) => sendTalkScheduledEmails(t, speakers, { env, origin }),
    });
    if (result.card && ts) await slack.update(channel, ts, result.card.text, result.card.blocks);
    if (result.message) await slack.post(channel, threadTs, result.message);
  } catch (err) {
    console.error('[slack-interactivity] speaker email failed', err);
    await slack
      .post(channel, threadTs, `Sorry, that did not work (${escMrkdwn((err as Error).message)}). Press Send email again in a minute; it never sends the same email twice.`)
      .catch(() => undefined);
  }
}
