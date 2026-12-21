import { afterEach, describe, expect, it, vi } from 'vitest';

import { elevate, isRoot, runCommand, runElevated } from '../../src/lib/exec.js';
import { createFakeRunner } from '../helpers/fake-runner.js';
import { stubUid } from '../helpers/uid.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('isRoot', () => {
  it('is true only for uid 0', () => {
    stubUid(0);
    expect(isRoot()).toBe(true);

    stubUid(1000);
    expect(isRoot()).toBe(false);
  });
});

describe('elevate', () => {
  it('uses non-interactive sudo so a password prompt fails fast instead of hanging', () => {
    stubUid(1000);

    expect(elevate('apt-get', ['update'])).toEqual({
      command: 'sudo',
      args: ['-n', 'apt-get', 'update'],
    });
  });

  it('runs directly when the action is already root, as it is in a container', () => {
    stubUid(0);

    expect(elevate('apt-get', ['update'])).toEqual({ command: 'apt-get', args: ['update'] });
  });
});

describe('runElevated', () => {
  it('forwards options to the underlying runner', async () => {
    stubUid(1000);
    const fake = createFakeRunner();

    await runElevated(fake.runner, 'rm', ['-f', '/tmp/x'], { silent: true });

    expect(fake.calls[0]?.commandLine).toBe('sudo -n rm -f /tmp/x');
    expect(fake.calls[0]?.options).toEqual({ silent: true });
  });
});

describe('runCommand', () => {
  it('captures stdout from a real process', async () => {
    const result = await runCommand('sh', ['-c', 'echo hello'], { silent: true });

    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('hello');
  });

  it('throws on a non-zero exit by default', async () => {
    await expect(runCommand('sh', ['-c', 'exit 3'], { silent: true })).rejects.toThrow();
  });

  it('reports a non-zero exit instead of throwing when asked', async () => {
    const result = await runCommand('sh', ['-c', 'exit 3'], {
      silent: true,
      ignoreReturnCode: true,
    });

    expect(result.exitCode).toBe(3);
  });

  it('rejects when the process cannot be started', async () => {
    await expect(runCommand('definitely-not-a-command', [], { silent: true })).rejects.toThrow();
  });

  it('kills a process that outlives its timeout', async () => {
    const started = Date.now();

    await expect(
      runCommand('sh', ['-c', 'sleep 10'], {
        silent: true,
        ignoreReturnCode: true,
        timeoutMs: 100,
      }),
    ).rejects.toThrow('timed out after 100ms');
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
