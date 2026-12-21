import { errorMessage } from './errors.js';

/** Clock used by {@link waitFor}. Tests substitute a virtual one. */
export interface WaitClock {
  readonly now: () => number;
  readonly sleep: (milliseconds: number) => Promise<void>;
}

export const defaultClock: WaitClock = {
  now: () => Date.now(),
  sleep: (milliseconds) =>
    new Promise((resolve) => {
      setTimeout(resolve, milliseconds);
    }),
};

export interface WaitOptions {
  /** Human-readable description of what is being waited for, used in errors. */
  readonly description: string;
  readonly timeoutMs: number;
  readonly intervalMs?: number;
  readonly clock?: WaitClock;
  /** Called once per failed attempt, for progress logging. */
  readonly onRetry?: (attempt: number) => void;
}

/** Polls until `condition` holds, or the timeout elapses. */
export async function waitUntil(
  condition: () => Promise<boolean>,
  options: WaitOptions,
): Promise<void> {
  await waitFor(async () => ((await condition()) ? true : undefined), options);
}

/** Runs `action` until it succeeds, or the timeout elapses. */
export async function retry<T>(action: () => Promise<T>, options: WaitOptions): Promise<T> {
  return (await waitFor(async () => ({ value: await action() }), options)).value;
}

export class TimeoutError extends Error {
  constructor(description: string, timeoutMs: number, lastReason: string | undefined) {
    const seconds = Math.round(timeoutMs / 1000);
    const suffix = lastReason === undefined ? '' : ` Last attempt: ${lastReason}`;
    super(`Timed out after ${seconds}s waiting for ${description}.${suffix}`);
    this.name = 'TimeoutError';
  }
}

/**
 * Polls `probe` until it returns a defined value or the timeout elapses. A
 * probe that throws counts as a failed attempt and polling continues.
 */
export async function waitFor<T>(
  probe: () => Promise<T | undefined>,
  options: WaitOptions,
): Promise<T> {
  const { description, timeoutMs, intervalMs = 2000, clock = defaultClock, onRetry } = options;
  const deadline = clock.now() + timeoutMs;

  let attempt = 0;
  let lastReason: string | undefined;

  for (;;) {
    attempt += 1;

    try {
      const value = await probe();
      if (value !== undefined) {
        return value;
      }
      lastReason = undefined;
    } catch (error) {
      lastReason = errorMessage(error);
    }

    if (clock.now() + intervalMs > deadline) {
      throw new TimeoutError(description, timeoutMs, lastReason);
    }

    onRetry?.(attempt);
    await clock.sleep(intervalMs);
  }
}
