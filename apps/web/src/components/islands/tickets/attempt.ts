import { useRef } from 'preact/hooks';

export interface AttemptKey {
  keyFor: (request: object) => string;
  /** The attempt is over (its order ended): the same request is a new one from now on. */
  forget: () => void;
}

/**
 * The key of one attempt to get a ticket: the same for the same request, so pressing the button
 * again after a lost answer gives the same ticket back and never a second one. A changed request is
 * a new attempt, and so is the same one after its order ended.
 */
export function attemptKey(): AttemptKey {
  let last = { request: '', key: '' };
  return {
    keyFor(request) {
      const text = JSON.stringify(request);
      if (last.request !== text) last = { request: text, key: crypto.randomUUID() };
      return last.key;
    },
    forget() {
      last = { request: '', key: '' };
    },
  };
}

export function useAttemptKey(): AttemptKey {
  const kept = useRef<AttemptKey>();
  return (kept.current ??= attemptKey());
}
