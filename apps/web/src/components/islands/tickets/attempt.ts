import { useRef } from 'preact/hooks';

/**
 * The key of one attempt to get a ticket: the same for the same request, so pressing the button
 * again after a lost answer gives the same ticket back and never a second one. A changed request is
 * a new attempt.
 */
export function useAttemptKey(): (request: object) => string {
  const last = useRef({ request: '', key: '' });
  return (request) => {
    const text = JSON.stringify(request);
    if (last.current.request !== text) last.current = { request: text, key: crypto.randomUUID() };
    return last.current.key;
  };
}
