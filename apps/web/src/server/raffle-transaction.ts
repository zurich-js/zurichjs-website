import { postgresRaffleStore, type RaffleStore } from '@zurichjs/raffle';
import { postgresFeeStore, postgresStore, type FeeStore, type SponsorStore } from '@zurichjs/sponsorship';
import { membershipDb } from './membership-db.ts';
import type { Env } from './http.ts';
import { sponsorStore } from './sponsor.ts';

type Stores = { raffles: RaffleStore; fees: FeeStore; readonly store: SponsorStore };
const locks = new WeakMap<RaffleStore, Map<string, Promise<void>>>();

/**
 * Keep the frozen quote, ledger and lifecycle changes in the same database commit. `id` is the raffle,
 * or the request that adds one; the raffle's row is locked when it exists.
 */
export async function raffleTransaction<T>(env: Env, id: string, injected: Partial<Stores>, change: (stores: Stores) => Promise<T>): Promise<T> {
  if (injected.raffles && injected.fees) {
    const { raffles, fees } = injected;
    const stores: Stores = {
      raffles,
      fees,
      get store() {
        return injected.store ?? sponsorStore(env);
      },
    };
    const queue = locks.get(raffles) ?? new Map<string, Promise<void>>();
    locks.set(raffles, queue);
    const previous = queue.get(id) ?? Promise.resolve();
    const result = previous.then(() => change(stores));
    const tail = result.then(
      () => {},
      () => {},
    );
    queue.set(id, tail);
    try {
      return await result;
    } finally {
      if (queue.get(id) === tail) queue.delete(id);
    }
  }
  const client = await membershipDb(env).connect();
  try {
    await client.query('begin');
    await client.query('select id from raffles where id=$1 or request_id=$1 for update', [id]);
    const result = await change({ raffles: postgresRaffleStore(client), fees: postgresFeeStore(client), store: postgresStore({ query: client.query.bind(client) }) });
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}
