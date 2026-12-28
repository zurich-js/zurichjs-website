import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { poll, pollDelay } from '../src/lib/poll.ts';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('asks often at first, then every 15 seconds', () => {
  expect(pollDelay(0)).toBe(2_000);
  expect(pollDelay(200)).toBe(15_000);
  for (let n = 0; n < 40; n++) expect(pollDelay(n + 1)).toBeGreaterThanOrEqual(pollDelay(n));
});

it('goes on until it is told to stop, and asks nothing after it was taken down', async () => {
  const ask = vi.fn(async (_: () => boolean, n: number) => n < 2);
  poll(ask, { now: true });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ask).toHaveBeenCalledTimes(3);

  const forever = vi.fn(async () => true);
  const stop = poll(forever);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(forever).toHaveBeenCalledTimes(1);
  stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(forever).toHaveBeenCalledTimes(1);
});
