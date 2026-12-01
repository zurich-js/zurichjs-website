/**
 * Deletes the people sponsors asked for (name, email, note) once nobody needs the request any more:
 * answered CONTACT_REQUEST_RETENTION_DAYS ago, or still open on a sponsorship that ended that long
 * ago, so nobody can add them. The last step of the daily check
 * (netlify/functions/sponsorship-daily.mts). It never throws. What it did not reach, the next run deletes.
 */
import type { SponsorStore } from '@zurichjs/sponsorship';
import { PER_SPONSOR_MS } from './sponsor-daily.ts';

/** The privacy policy names this number. */
export const CONTACT_REQUEST_RETENTION_DAYS = 90;
export const DELETE_BATCH = 200;

/** `store` is a function so that a database that is not configured is caught here too. */
export async function deleteOldContactRequests(store: () => Pick<SponsorStore, 'deleteContactRequests'>, budget: { remaining(): number }, now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - CONTACT_REQUEST_RETENTION_DAYS * 86_400_000);
  let deleted = 0;
  try {
    while (budget.remaining() >= PER_SPONSOR_MS) {
      const n = await store().deleteContactRequests(before, DELETE_BATCH);
      deleted += n;
      if (n < DELETE_BATCH) break;
    }
  } catch (cause) {
    console.error('[sponsorship-daily] old requests for people not deleted, tried again on the next run', cause);
  }
  if (deleted) console.log(`[sponsorship-daily] requests for people deleted: ${deleted}`);
  return deleted;
}
