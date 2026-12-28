import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rememberAttempt, signInFailure, takeAttempt } from '../src/lib/sign-in.ts';

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('starts one attempt again once, to where it was going', () => {
  expect(takeAttempt()).toBeUndefined();
  rememberAttempt('/events/feb?signed-in=1');
  expect(takeAttempt()).toBe('/events/feb?signed-in=1');
  expect(takeAttempt()).toBeUndefined();
});

it('forgets it after an hour, and does without storage', () => {
  rememberAttempt('/tickets');
  vi.setSystemTime(Date.now() + 61 * 60_000);
  expect(takeAttempt()).toBeUndefined();
  vi.stubGlobal('localStorage', undefined);
  rememberAttempt('/tickets');
  expect(takeAttempt()).toBeUndefined();
});

it.each([
  ['link=sane&error=state_mismatch', 'late'],
  ['link=sane&error=unable_to_get_user_info', 'sane'],
  ['link=invalid&error=INVALID_TOKEN', 'invalid'],
  ['error=INVALID_TOKEN', 'invalid'],
  ['signed-in=1', undefined],
])('reads %s as %s', (query, failure) => {
  expect(signInFailure(new URLSearchParams(query))).toBe(failure);
});
