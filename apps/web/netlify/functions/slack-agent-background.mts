/**
 * One agent turn, run as a Netlify Background Function (up to 15 minutes; Slack already got its
 * 200 from slack-events). Reads the thread, runs the model with the draft-only tools, and posts
 * the reply with Publish / Discard buttons. See packages/agent and docs/systems/slack-agent.md.
 * Env: SLACK_SIGNING_SECRET, SLACK_AGENT_BOT_TOKEN, SANITY_AGENT_TOKEN, LLM_PROVIDER, LLM_MODEL,
 * LLM_API_KEY (LLM_BASE_URL), SANITY_STUDIO_URL, DRAFT_PREVIEW_URL (optional).
 * With the membership database (DATABASE_URL or MEMBERSHIP_DB_URL), it also answers questions
 * about members (read-only; src/server/membership-agent.ts) and adds cards with buttons, and
 * about sponsors (read-only; src/server/sponsor-agent.ts).
 */
import {
  changeBlocks,
  copyMessages,
  escMrkdwn,
  helpText,
  isHelpRequest,
  modelFromEnv,
  runTurn,
  sanityStore,
  slackApi,
  textBlocks,
  threadToMessages,
  verifyInternal,
  withAsked,
} from '@zurichjs/agent';
import { siteOrigin } from '../../src/server/auth.ts';
import { memberActionBlocks } from '../../src/server/membership-actions.ts';
import { MEMBERSHIP_INSTRUCTIONS, MemberCards, memberCardBlocks, memberListMessages, membershipTools } from '../../src/server/membership-agent.ts';
import { memberStore } from '../../src/server/membership-db.ts';
import { migrationOfferBlocks } from '../../src/server/membership-migration.ts';
import { sponsorStore } from '../../src/server/sponsor.ts';
import { SPONSORSHIP_INSTRUCTIONS, sponsorshipTools } from '../../src/server/sponsor-agent.ts';

interface Job {
  channel: string;
  ts: string;
  threadTs: string;
  user: string;
  text: string;
}

const log = (m: string) => console.log(`[slack-agent] ${m}`);

export default async (req: Request) => {
  const raw = await req.text();
  if (!(await verifyInternal(process.env.SLACK_SIGNING_SECRET, raw, req.headers.get('x-agent-signature')))) {
    log('rejected: bad internal signature (SLACK_SIGNING_SECRET differs between the two functions?)');
    return new Response('Forbidden', { status: 403 });
  }
  const job = JSON.parse(raw) as Job;
  const env = process.env;
  const started = Date.now();
  log(`mention in ${job.channel} (thread ${job.threadTs}) from ${job.user}`);
  // Everything is inside the try: a failure anywhere is logged and, when Slack is reachable, said in the thread.
  let slack: ReturnType<typeof slackApi> | undefined;
  let drafts = 0;
  try {
    slack = slackApi(env);
    const bot = await slack.botUserId();
    const thread = withAsked(await slack.replies(job.channel, job.threadTs), { ts: job.ts, user: job.user, text: job.text });
    log(`thread has ${thread.length} message(s)`);

    const members = membersOrNull(env);
    if (isHelpRequest(job.text)) {
      // A fixed answer, no model call: always right, instant, and free.
      await slack.post(job.channel, job.threadTs, helpText(!!members));
      log('answered help');
      return new Response(null, { status: 204 });
    }

    await slack.react(job.channel, job.ts, 'eyes');
    const cards = new MemberCards();
    log(`running the model (${env.LLM_PROVIDER ?? 'openai'} ${env.LLM_MODEL ?? '(no LLM_MODEL)'}), membership tools ${members ? 'on' : 'off'}`);
    const { text, changes, copies, error } = await runTurn({
      model: modelFromEnv(env),
      store: sanityStore(env),
      messages: threadToMessages(thread, bot, job.ts),
      extra: members
        ? { tools: { ...membershipTools(members, cards), ...sponsorshipTools(sponsorStore(env)) }, instructions: `${MEMBERSHIP_INSTRUCTIONS}\n\n${SPONSORSHIP_INSTRUCTIONS}` }
        : undefined,
    });
    drafts = changes.length;
    if (error) console.error(`[slack-agent] the model failed after ${drafts} draft change(s)`, error);
    const studioUrl = env.SANITY_STUDIO_URL ?? 'https://zurichjs.sanity.studio';
    const memberBlocks = [
      ...memberCardBlocks(cards.list()),
      ...(cards.offered().length ? memberActionBlocks(cards.offered(), siteOrigin(env)) : []),
      ...(cards.migration ? migrationOfferBlocks() : []),
    ];
    const blocks = changes.length
      ? [...changeBlocks(text, changes, { studioUrl, previewUrl: env.DRAFT_PREVIEW_URL }), ...memberBlocks]
      : memberBlocks.length
        ? [...textBlocks(text), ...memberBlocks]
        : undefined;
    await slack.post(job.channel, job.threadTs, text, blocks);
    const list = cards.memberList();
    for (const m of [...memberListMessages(list), ...cards.formatted, ...copies.flatMap(copyMessages)]) await slack.post(job.channel, job.threadTs, m.text, m.blocks);
    log(`replied in ${((Date.now() - started) / 1000).toFixed(1)}s: ${changes.length} draft change(s), ${cards.list().length} member card(s), ${list.length} member(s) listed`);
  } catch (err) {
    console.error('[slack-agent] turn failed', err);
    await slack
      ?.post(
        job.channel,
        job.threadTs,
        `Sorry, something went wrong (${escMrkdwn((err as Error).message)}). ${drafts ? `I had changed ${drafts} draft(s) already: find them in the Studio. Nothing was published.` : 'Nothing was changed.'}`,
      )
      .catch((e: Error) => log(`could not post the error to Slack either: ${e.message}`));
  }
  return new Response(null, { status: 204 });
};

/** The member store, or null when the membership database is not configured (the content agent still works). */
function membersOrNull(env: NodeJS.ProcessEnv) {
  try {
    return memberStore(env);
  } catch {
    return null;
  }
}
