/**
 * Once a day (07:30 UTC): ends confirmed resignations of members who pay by cash or bank transfer
 * on their paid-until day and sends queued notices (src/server/membership-daily.ts), then deletes
 * expired sign-ins and anonymises members a year after their membership ended
 * (src/server/member-retention.ts). Those two run even when a notice failed, in what is left of 25 s.
 * Env: DATABASE_URL, STRIPE_SECRET_KEY, SLACK_AGENT_BOT_TOKEN, SLACK_MEMBERSHIP_CHANNEL_ID.
 */
import { deadline, SCHEDULED_BUDGET_MS } from '../../src/server/deadline.ts';
import { anonymiseEndedMembers, deleteExpiredSignIns, PER_MEMBER_MS } from '../../src/server/member-retention.ts';
import { membershipDb, memberStore } from '../../src/server/membership-db.ts';
import { membershipDailyCheck } from '../../src/server/membership-daily.ts';

export default async () => {
  const env = process.env;
  const budget = deadline(SCHEDULED_BUDGET_MS);
  const step = async (name: string, work: () => Promise<unknown>) => {
    try {
      console.log(`[membership-daily] ${name} ${JSON.stringify(await work())}`);
    } catch (err) {
      console.error(`[membership-daily] ${name} failed`, err);
    }
  };
  await step('check', () => membershipDailyCheck({ env, store: memberStore(env) }));
  if (budget.remaining() >= PER_MEMBER_MS) await step('expired sign-ins', () => deleteExpiredSignIns(membershipDb(env)));
  if (budget.remaining() >= PER_MEMBER_MS) await step('retention', () => anonymiseEndedMembers({ env, store: memberStore(env), fetch: budget.fetch(), deadline: budget }));
};

export const config = { schedule: '30 7 * * *' };
