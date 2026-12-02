/**
 * What the daily membership job (netlify/functions/membership-daily.mts) deletes, after its payment
 * steps: the personal data of members whose membership ended a year ago (docs/domains/membership/overview.md,
 * Data retention), and sign-in rows nobody can use any more.
 */
import { AnonymiseRefused, type Member, type MemberStore, type Queryable } from '@zurichjs/membership';
import type { Env } from './http.ts';
import { notify, type MembershipSlack } from './membership-slack.ts';
import { AlreadySubscribed, assertNoSubscription, openInvoices, type StripeDeps } from './membership-stripe.ts';

const BATCH = 50;
/** Nothing is started with less than this left: Stripe is asked twice, then one transaction. */
export const PER_MEMBER_MS = 6_000;

export interface RetentionDeps {
  env: Env;
  store: MemberStore;
  fetch?: typeof fetch;
  slack?: MembershipSlack;
  log?: (m: string) => void;
  deadline?: { remaining(): number };
}

export interface RetentionResult {
  anonymised: number;
  /** Open invoices, a running subscription or other payment work; asked again on every run. */
  kept: number;
  /** Stripe or the database did not answer. */
  failed: number;
  /** Not reached in this run's time. */
  deferred: number;
}

async function owesOrPays(m: Member, stripe: StripeDeps): Promise<boolean> {
  if (!m.stripeCustomerId) return !!m.stripeSubscriptionId;
  if ((await openInvoices(m, stripe)) > 0) return true;
  try {
    await assertNoSubscription(m.stripeCustomerId, stripe);
    return false;
  } catch (cause) {
    if (cause instanceof AlreadySubscribed) return true;
    throw cause;
  }
}

/** Every member is decided again inside the transaction that holds its row, so one who rejoins meanwhile is kept. */
export async function anonymiseEndedMembers(deps: RetentionDeps): Promise<RetentionResult> {
  const { store } = deps;
  const log = deps.log ?? console.log;
  const out: RetentionResult = { anonymised: 0, kept: 0, failed: 0, deferred: 0 };
  const due = await store.dueForAnonymisation(BATCH);
  for (const [i, candidate] of due.entries()) {
    if (deps.deadline && deps.deadline.remaining() < PER_MEMBER_MS) {
      out.deferred = due.length - i;
      break;
    }
    try {
      const done = await store.transaction(async (tx) => {
        const m = await tx.get(candidate.id);
        if (m?.status !== 'ended' || (await owesOrPays(m, deps))) return false;
        await tx.anonymise(m.id, 'membership-daily');
        return true;
      });
      out[done ? 'anonymised' : 'kept']++;
    } catch (cause) {
      out[cause instanceof AnonymiseRefused ? 'kept' : 'failed']++;
      log(`[membership-daily] ${candidate.id} not anonymised: ${(cause as Error).message}`);
    }
  }
  if (out.anonymised) await notify(`:wastebasket: ${out.anonymised} ended membership${out.anonymised === 1 ? '' : 's'} anonymised, one year after the end.`, { ...deps, log });
  return out;
}

/** Sign-in rows hold IP addresses, browsers and email addresses. Better Auth leaves them after they expire. */
export async function deleteExpiredSignIns(db: Queryable): Promise<{ sessions: number; links: number; limits: number; attempts: number }> {
  const { rows } = await db.query<{ sessions: number; links: number; limits: number; attempts: number }>(
    `with sessions as (delete from session where "expiresAt" < now() returning 1),
          links as (delete from verification where "expiresAt" < now() returning 1),
          limits as (delete from "rateLimit" where "lastRequest" < extract(epoch from now() - interval '1 day') * 1000 returning 1),
          attempts as (delete from admin_login_attempts where at < now() - interval '1 day' returning 1)
     select (select count(*)::int from sessions) as sessions, (select count(*)::int from links) as links,
            (select count(*)::int from limits) as limits, (select count(*)::int from attempts) as attempts`,
  );
  return rows[0]!;
}
