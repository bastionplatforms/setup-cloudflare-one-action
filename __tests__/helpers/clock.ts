import type { WaitClock } from '../../src/lib/wait.js';

/** Advances virtual time on sleep, so polling costs no wall-clock time. */
export function fakeClock(): WaitClock {
  let current = 0;

  return {
    now: () => current,
    sleep: (milliseconds) => {
      current += milliseconds;
      return Promise.resolve();
    },
  };
}
