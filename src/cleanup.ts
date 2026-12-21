import * as core from '@actions/core';

import { runCommand, type CommandRunner } from './lib/exec.js';
import { errorMessage } from './lib/errors.js';
import { MDM_CONFIG_PATH, removeMdmConfig } from './client/mdm-config.js';
import { getBooleanState, StateKey } from './state.js';
import { WarpCli } from './client/warp-cli.js';
import { defaultClock, retry, waitUntil, type WaitClock } from './lib/wait.js';

/** Milliseconds to keep retrying deregistration. */
const TEARDOWN_TIMEOUT_MS = 30_000;

/** Disconnecting matters less than deregistering, so it gets less time. */
const DISCONNECT_TIMEOUT_MS = 10_000;

export interface CleanupOptions {
  readonly runner?: CommandRunner;
  /** Overridable so tests can poll on virtual time. */
  readonly clock?: WaitClock;
}

/**
 * Undoes what {@link run} did, however far it got. Every failure is reported
 * as a warning rather than failing the job, whose result is already decided.
 *
 * `mdm.xml` is removed before deregistering, and the delete repeats while
 * `registration show` still reports a device, since the daemon refuses
 * commands while busy.
 */
export async function cleanup(options: CleanupOptions = {}): Promise<void> {
  const runner = options.runner ?? runCommand;
  const warp = new WarpCli(runner);
  const clock = options.clock ?? defaultClock;
  const retrying = { timeoutMs: TEARDOWN_TIMEOUT_MS, clock };

  if (!getBooleanState(StateKey.Configured)) {
    return;
  }

  if (!getBooleanState(StateKey.Cleanup)) {
    core.info('Skipping cleanup because the cleanup input is false.');
    return;
  }

  const installed = await warp.isInstalled();
  if (installed) {
    await attempt('disconnect the tunnel', () =>
      retry(() => warp.disconnect(), {
        ...retrying,
        timeoutMs: DISCONNECT_TIMEOUT_MS,
        description: 'the tunnel to disconnect',
      }),
    );
  }

  // Removed before deregistering, so the daemon has no credentials to register
  // again with while the loop below confirms the device is gone.
  await attempt(`remove ${MDM_CONFIG_PATH}`, () => removeMdmConfig(runner));

  if (installed) {
    // `registration show` cannot tell a missing registration from a busy
    // daemon, so only a delete that succeeds ends the loop. It repeats while a
    // device is still reported, because the daemon can re-register from mdm.xml.
    await attempt('delete the device registration', () =>
      waitUntil(
        async () => {
          await warp.deleteRegistration();
          return !(await warp.isRegistered());
        },
        { ...retrying, description: 'the device registration to be deleted' },
      ),
    );
  }
}

async function attempt(description: string, action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch (error) {
    core.warning(`Could not ${description}: ${errorMessage(error)}`);
  }
}
