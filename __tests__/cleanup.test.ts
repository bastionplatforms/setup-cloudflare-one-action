import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MDM_CONFIG_PATH } from '../src/client/mdm-config.js';
import { cleanup } from '../src/cleanup.js';
import { StateKey } from '../src/state.js';
import { fakeClock } from './helpers/clock.js';
import { createFakeRunner, type StubResponse } from './helpers/fake-runner.js';
import { clearState, setState } from './helpers/state.js';
import { stubUid } from './helpers/uid.js';

const DEVICE = 'Device ID: 0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e';

/** An installed client that reports no registration. */
const INSTALLED: StubResponse[] = [
  { match: 'warp-cli --version', stdout: 'warp-cli 2026.6.822.0' },
  { match: 'registration show', exitCode: 1 },
];

beforeEach(() => {
  stubUid(1001);
  clearState();
});

afterEach(() => {
  vi.restoreAllMocks();
  clearState();
});

describe('cleanup', () => {
  it('does nothing when the main step never wrote a configuration', async () => {
    const fake = createFakeRunner();

    await cleanup({ runner: fake.runner, clock: fakeClock() });

    expect(fake.calls).toEqual([]);
  });

  it('honors cleanup: false', async () => {
    setState({ [StateKey.Configured]: 'true', [StateKey.Cleanup]: 'false' });
    const fake = createFakeRunner();

    await cleanup({ runner: fake.runner, clock: fakeClock() });

    expect(fake.calls).toEqual([]);
  });

  it('disconnects, removes the configuration, then deletes the registration', async () => {
    setState({ [StateKey.Configured]: 'true', [StateKey.Cleanup]: 'true' });
    let deleted = false;
    const fake = createFakeRunner(INSTALLED);

    await cleanup({
      runner: (command, args, options) => {
        if (args.includes('delete')) {
          deleted = true;
        }
        if (args.includes('show') && !deleted) {
          return Promise.resolve({ exitCode: 0, stdout: DEVICE, stderr: '' });
        }
        return fake.runner(command, args, options);
      },
      clock: fakeClock(),
    });

    expect(fake.commandLines()).toEqual([
      'warp-cli --version',
      'warp-cli --accept-tos disconnect',
      `sudo -n rm -f ${MDM_CONFIG_PATH}`,
      'sudo -n warp-cli --accept-tos registration delete',
      'warp-cli --accept-tos registration show',
    ]);
  });

  it('deletes again when the daemon re-registers after the first delete', async () => {
    setState({ [StateKey.Configured]: 'true', [StateKey.Cleanup]: 'true' });
    let deletes = 0;
    const fake = createFakeRunner(INSTALLED);

    await cleanup({
      runner: (command, args, options) => {
        if (args.includes('delete')) {
          deletes += 1;
        }
        if (args.includes('show') && deletes < 2) {
          return Promise.resolve({ exitCode: 0, stdout: DEVICE, stderr: '' });
        }
        return fake.runner(command, args, options);
      },
      clock: fakeClock(),
    });

    expect(deletes).toBe(2);
  });

  it('still deregisters when the main step failed before registration was seen', async () => {
    // Configured is saved before mdm.xml is written, so any later failure in
    // the main step still leaves the post step a reason to deregister.
    setState({ [StateKey.Configured]: 'true', [StateKey.Cleanup]: 'true' });
    const fake = createFakeRunner([
      ...INSTALLED,
      { match: 'registration show', stdout: DEVICE },
      { match: 'registration delete', exitCode: 1 },
    ]);

    await cleanup({ runner: fake.runner, clock: fakeClock() });

    expect(fake.commandLines()).toContain('sudo -n warp-cli --accept-tos registration delete');
  });

  it('deletes even when registration show fails, as it does while the daemon is busy', async () => {
    setState({ [StateKey.Configured]: 'true', [StateKey.Cleanup]: 'true' });
    const fake = createFakeRunner([...INSTALLED, { match: 'registration show', exitCode: 1 }]);

    await cleanup({ runner: fake.runner, clock: fakeClock() });

    expect(fake.commandLines()).toContain('sudo -n warp-cli --accept-tos registration delete');
  });

  it('retries a failed delete even when registration show reports no device', async () => {
    setState({ [StateKey.Configured]: 'true', [StateKey.Cleanup]: 'true' });
    let deletes = 0;
    const fake = createFakeRunner(INSTALLED);

    await cleanup({
      runner: (command, args, options) => {
        if (args.includes('delete')) {
          deletes += 1;
          if (deletes === 1) {
            return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'IPC call hit a timeout' });
          }
        }
        return fake.runner(command, args, options);
      },
      clock: fakeClock(),
    });

    expect(deletes).toBe(2);
  });

  it('treats a missing registration as already deleted', async () => {
    setState({ [StateKey.Configured]: 'true', [StateKey.Cleanup]: 'true' });
    const written: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    const fake = createFakeRunner([
      ...INSTALLED,
      {
        match: 'registration delete',
        exitCode: 1,
        stdout: 'Error: Missing registration. Try running: "warp-cli registration new"',
      },
    ]);

    await cleanup({ runner: fake.runner, clock: fakeClock() });

    expect(fake.commandLines().filter((line) => line.includes('delete'))).toHaveLength(1);
    expect(written.join('')).not.toContain('::warning::');
  });

  it('removes the configuration when warp-cli cannot be launched', async () => {
    setState({ [StateKey.Configured]: 'true', [StateKey.Cleanup]: 'true' });
    const fake = createFakeRunner();

    await cleanup({
      runner: (command, args, options) =>
        command === 'warp-cli'
          ? Promise.reject(Object.assign(new Error('spawn warp-cli ENOENT'), { code: 'ENOENT' }))
          : fake.runner(command, args, options),
      clock: fakeClock(),
    });

    expect(fake.commandLines()).toEqual([`sudo -n rm -f ${MDM_CONFIG_PATH}`]);
  });

  it('still deregisters when the version check times out', async () => {
    setState({ [StateKey.Configured]: 'true', [StateKey.Cleanup]: 'true' });
    const fake = createFakeRunner(INSTALLED);

    await cleanup({
      runner: (command, args, options) =>
        args.includes('--version')
          ? Promise.reject(new Error("The process 'warp-cli' timed out after 30000ms"))
          : fake.runner(command, args, options),
      clock: fakeClock(),
    });

    expect(fake.commandLines()).toContain('sudo -n warp-cli --accept-tos registration delete');
  });

  it('only removes the configuration when the client never got installed', async () => {
    setState({ [StateKey.Configured]: 'true', [StateKey.Cleanup]: 'true' });
    const fake = createFakeRunner([{ match: 'warp-cli --version', exitCode: 127 }]);

    await cleanup({ runner: fake.runner, clock: fakeClock() });

    expect(fake.commandLines()).toEqual(['warp-cli --version', `sudo -n rm -f ${MDM_CONFIG_PATH}`]);
  });

  it('warns instead of failing, and carries on, when teardown does not work', async () => {
    setState({ [StateKey.Configured]: 'true', [StateKey.Cleanup]: 'true' });
    const fake = createFakeRunner([
      ...INSTALLED,
      { match: 'disconnect', exitCode: 1 },
      { match: 'registration show', stdout: DEVICE },
      { match: 'registration delete', exitCode: 1 },
    ]);

    await expect(cleanup({ runner: fake.runner, clock: fakeClock() })).resolves.toBeUndefined();

    expect(fake.commandLines()).toContain(`sudo -n rm -f ${MDM_CONFIG_PATH}`);
  });
});
