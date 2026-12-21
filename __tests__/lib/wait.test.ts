import { describe, expect, it, vi } from 'vitest';

import { defaultClock, TimeoutError, waitFor, waitUntil } from '../../src/lib/wait.js';
import { fakeClock } from '../helpers/clock.js';

describe('waitFor', () => {
  it('returns the first defined value without sleeping', async () => {
    const clock = fakeClock();

    await expect(
      waitFor(() => Promise.resolve('ready'), { description: 'x', timeoutMs: 1000, clock }),
    ).resolves.toBe('ready');
    expect(clock.now()).toBe(0);
  });

  it('keeps polling until the probe succeeds', async () => {
    const clock = fakeClock();
    const probe = vi
      .fn<() => Promise<string | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue('ready');

    await expect(
      waitFor(probe, { description: 'x', timeoutMs: 10_000, intervalMs: 100, clock }),
    ).resolves.toBe('ready');

    expect(probe).toHaveBeenCalledTimes(3);
    expect(clock.now()).toBe(200);
  });

  it('treats a throwing probe as a retryable failure', async () => {
    const clock = fakeClock();
    const probe = vi
      .fn<() => Promise<string | undefined>>()
      .mockRejectedValueOnce(new Error('daemon not up'))
      .mockResolvedValue('ready');

    await expect(
      waitFor(probe, { description: 'x', timeoutMs: 10_000, intervalMs: 100, clock }),
    ).resolves.toBe('ready');
  });

  it('reports the last failure reason when it times out', async () => {
    const clock = fakeClock();
    const probe = vi.fn<() => Promise<string | undefined>>().mockRejectedValue(new Error('nope'));

    await expect(
      waitFor(probe, { description: 'the thing', timeoutMs: 500, intervalMs: 100, clock }),
    ).rejects.toThrow(/Timed out after 1s waiting for the thing\. Last attempt: nope/);
  });

  it('throws a TimeoutError so callers can distinguish it', async () => {
    const clock = fakeClock();

    await expect(
      waitFor(() => Promise.resolve(undefined), {
        description: 'x',
        timeoutMs: 100,
        intervalMs: 50,
        clock,
      }),
    ).rejects.toBeInstanceOf(TimeoutError);
  });

  it('reports progress through onRetry', async () => {
    const clock = fakeClock();
    const onRetry = vi.fn();
    const probe = vi
      .fn<() => Promise<string | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue('ready');

    await waitFor(probe, { description: 'x', timeoutMs: 1000, intervalMs: 10, clock, onRetry });

    expect(onRetry).toHaveBeenCalledWith(1);
  });

  it('does not sleep past the deadline', async () => {
    const clock = fakeClock();

    await expect(
      waitFor(() => Promise.resolve(undefined), {
        description: 'x',
        timeoutMs: 250,
        intervalMs: 100,
        clock,
      }),
    ).rejects.toBeInstanceOf(TimeoutError);

    expect(clock.now()).toBeLessThanOrEqual(250);
  });
});

describe('defaultClock', () => {
  it('reads real time and really sleeps', async () => {
    const before = defaultClock.now();
    await defaultClock.sleep(5);

    expect(defaultClock.now()).toBeGreaterThanOrEqual(before);
  });
});

describe('waitUntil', () => {
  it('returns once the condition holds', async () => {
    const condition = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);

    await expect(
      waitUntil(condition, {
        description: 'x',
        timeoutMs: 10_000,
        intervalMs: 10,
        clock: fakeClock(),
      }),
    ).resolves.toBeUndefined();

    expect(condition).toHaveBeenCalledTimes(2);
  });

  it('times out while the condition stays false', async () => {
    await expect(
      waitUntil(() => Promise.resolve(false), {
        description: 'x',
        timeoutMs: 100,
        intervalMs: 50,
        clock: fakeClock(),
      }),
    ).rejects.toBeInstanceOf(TimeoutError);
  });
});
