/**
 * Asking again until something has happened: often at first, because most payments are confirmed within
 * seconds, and then less and less. Every buyer behind one address shares the server's limits (server/tickets.ts).
 */
const FIRST_MS = 2_000;
const SLOWEST_MS = 15_000;

/** How long to wait after the nth question, counted from 0. */
export const pollDelay = (n: number): number => Math.min(SLOWEST_MS, Math.round(FIRST_MS * 1.2 ** n));

/**
 * Calls `ask` after each delay until it answers false, or until the returned function is called. `ask` gets a
 * function that tells whether anyone still waits for its answer.
 */
export function poll(ask: (wanted: () => boolean, n: number) => Promise<boolean>, { now = false } = {}): () => void {
  let on = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wanted = () => on;
  const wait = (n: number) => {
    timer = setTimeout(() => void turn(n), pollDelay(n));
  };
  const turn = async (n: number) => {
    if ((await ask(wanted, n)) && on) wait(n + 1);
  };
  if (now) void turn(0);
  else wait(0);
  return () => {
    on = false;
    clearTimeout(timer);
  };
}
