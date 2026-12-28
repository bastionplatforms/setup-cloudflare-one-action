import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CommandRunner } from '../src/lib/exec.js';
import { MDM_CONFIG_PATH } from '../src/client/mdm-config.js';
import type { ClientInputs } from '../src/inputs/read-inputs.js';
import { run } from '../src/run.js';
import { fakeClock } from './helpers/clock.js';
import { createFakeRunner, type StubResponse } from './helpers/fake-runner.js';
import { captureSavedState, clearState } from './helpers/state.js';
import { stubUid } from './helpers/uid.js';

const INPUTS: ClientInputs = {
  mode: 'all',
  organization: 'example-team',
  mdmConfig: { organization: 'example-team', auth_client_secret: 'secret' },
  version: 'latest',
  connect: true,
  virtualNetwork: undefined,
  registrationTimeoutMs: 1,
  connectTimeoutMs: 60_000,
  cleanup: true,
};

const VNET_OUTPUT = `Currently selected: 00000000-0000-4000-a000-000000000000

Virtual Networks:
  ID: abcdef12-3456-4789-abcd-ef1234567890
  Name: staging-vpc
  Comment: Tunnel virtual network for staging
  Default: false

  ID: 00000000-0000-4000-a000-000000000000
  Name: default
  Comment: 
  Default: true
`;

const REGISTERED = 'Device ID: 0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e';

const SETTINGS = [
  '(network policy)\tWARP tunnel protocol: MASQUE',
  '(network policy)\tPost-quantum support for MASQUE: Enabled (downgrades allowed)',
].join('\n');

/**
 * A client that starts disconnected on the default network, connects when
 * asked and switches network when told to, recording every call.
 */
function simulatedClient(stubs: StubResponse[] = HAPPY_PATH) {
  const fake = createFakeRunner(stubs);
  let connected = false;
  let selected = '00000000-0000-4000-a000-000000000000';

  const runner: CommandRunner = async (command, args, options) => {
    const result = await fake.runner(command, args, options);
    const verb = args.filter((arg) => arg !== '--accept-tos');

    if (verb[0] === 'connect') {
      connected = true;
    } else if (verb[0] === 'vnet' && verb[1] !== undefined) {
      selected = verb[1];
    } else if (verb[0] === 'vnet') {
      return {
        ...result,
        stdout: VNET_OUTPUT.replace(/^Currently selected: .*$/m, `Currently selected: ${selected}`),
      };
    } else if (verb[0] === 'status') {
      return { ...result, stdout: `Status update: ${connected ? 'Connected' : 'Disconnected'}` };
    }

    return result;
  };

  return { ...fake, runner };
}

/** A runner where every step succeeds on the first attempt. */
const HAPPY_PATH: StubResponse[] = [
  { match: 'systemctl is-active', exitCode: 1 },
  { match: 'warp-cli --version', stdout: 'warp-cli 2026.6.822.0' },
  { match: '--accept-tos status', stdout: 'Status update: Connected' },
  { match: 'registration show', stdout: REGISTERED },
  { match: '--accept-tos settings', stdout: SETTINGS },
  { match: /--accept-tos vnet$/, stdout: VNET_OUTPUT },
];

beforeEach(() => {
  stubUid(1001);
  clearState();
});

afterEach(() => {
  vi.restoreAllMocks();
  clearState();
});

describe('run', () => {
  it('refuses to run anywhere but Linux', async () => {
    await expect(run({ platform: 'darwin' })).rejects.toThrow(
      /supports Linux runners only, but the runner reports "darwin"/,
    );
  });

  it('writes the configuration, installs, registers and connects', async () => {
    const fake = simulatedClient();
    const install = vi.fn().mockResolvedValue(undefined);

    await run({
      platform: 'linux',
      runner: fake.runner,
      inputs: INPUTS,
      install,
      clock: fakeClock(),
    });

    expect(install).toHaveBeenCalledWith({ runner: fake.runner, version: 'latest' });

    const lines = fake.commandLines();
    expect(lines.some((line) => line.endsWith(MDM_CONFIG_PATH))).toBe(true);
    expect(lines).toContain('warp-cli --accept-tos connect');
  });

  describe('with mode install', () => {
    it('installs and stops: no configuration, registration or state for cleanup', async () => {
      const state = await captureSavedState();

      try {
        const fake = createFakeRunner(HAPPY_PATH);
        const install = vi.fn().mockResolvedValue(undefined);

        await run({
          platform: 'linux',
          runner: fake.runner,
          inputs: { mode: 'install', version: '2026.6.822.0' },
          install,
          clock: fakeClock(),
        });

        expect(install).toHaveBeenCalledWith({ runner: fake.runner, version: '2026.6.822.0' });
        expect(fake.commandLines()).toEqual(['warp-cli --version']);
        expect(await state.read()).toBe('');
      } finally {
        state.restore();
      }
    });
  });

  describe('with mode connect', () => {
    it('configures and connects the installed client without installing', async () => {
      const fake = simulatedClient();
      const install = vi.fn().mockResolvedValue(undefined);

      await run({
        platform: 'linux',
        runner: fake.runner,
        inputs: { ...INPUTS, mode: 'connect' },
        install,
        clock: fakeClock(),
      });

      expect(install).not.toHaveBeenCalled();
      const lines = fake.commandLines();
      expect(lines.some((line) => line.endsWith(MDM_CONFIG_PATH))).toBe(true);
      expect(lines).toContain('warp-cli --accept-tos connect');
    });

    it('fails before writing anything when the client is not installed', async () => {
      const state = await captureSavedState();

      try {
        const fake = createFakeRunner([
          ...HAPPY_PATH,
          { match: 'warp-cli --version', exitCode: 127 },
        ]);

        await expect(
          run({
            platform: 'linux',
            runner: fake.runner,
            inputs: { ...INPUTS, mode: 'connect' },
            install: () => Promise.resolve(),
            clock: fakeClock(),
          }),
        ).rejects.toThrow(/not installed, and mode is connect/);

        expect(fake.commandLines()).toEqual(['warp-cli --version']);
        expect(await state.read()).toBe('');
      } finally {
        state.restore();
      }
    });
  });

  describe('with mode disconnect', () => {
    const disconnect = (runner: CommandRunner, clock = fakeClock()) =>
      run({
        platform: 'linux',
        runner,
        inputs: { mode: 'disconnect' },
        install: () => Promise.reject(new Error('must not install')),
        clock,
      });

    function connectedClient(failures = 0) {
      const fake = createFakeRunner(HAPPY_PATH);
      let remaining = failures;
      let connected = true;

      const runner: CommandRunner = async (command, args, options) => {
        const result = await fake.runner(command, args, options);
        if (args.includes('disconnect')) {
          if (remaining > 0) {
            remaining -= 1;
            throw new Error('The IPC call hit a timeout');
          }
          connected = false;
        }
        return args.includes('status')
          ? { ...result, stdout: `Status update: ${connected ? 'Connected' : 'Disconnected'}` }
          : result;
      };

      return { ...fake, runner };
    }

    it('disconnects and confirms it, leaving registration and state alone', async () => {
      const state = await captureSavedState();

      try {
        const fake = connectedClient();

        await disconnect(fake.runner);

        expect(fake.commandLines()).toEqual([
          'warp-cli --version',
          'warp-cli --accept-tos status',
          'warp-cli --accept-tos disconnect',
          'warp-cli --accept-tos status',
        ]);
        expect(await state.read()).toBe('');
      } finally {
        state.restore();
      }
    });

    it('confirms a successful disconnect without waiting for another poll', async () => {
      const sleep = vi.fn(() => Promise.resolve());

      await disconnect(connectedClient().runner, { ...fakeClock(), sleep });

      expect(sleep).not.toHaveBeenCalled();
    });

    it('retries while the daemon is busy', async () => {
      const fake = connectedClient(2);

      await disconnect(fake.runner);

      expect(fake.commandLines().filter((line) => line.endsWith(' disconnect'))).toHaveLength(3);
    });

    it.each(['Status update: Disconnected', 'Status update: Unable\nReason: Registration Missing'])(
      'succeeds without disconnecting when the client reports %j',
      async (stdout) => {
        const fake = createFakeRunner([...HAPPY_PATH, { match: '--accept-tos status', stdout }]);

        await disconnect(fake.runner);

        expect(fake.findCall(' disconnect')).toBeUndefined();
      },
    );

    it('fails when the tunnel stays up', async () => {
      const fake = createFakeRunner(HAPPY_PATH);

      await expect(disconnect(fake.runner)).rejects.toThrow(
        /Timed out after 60s waiting for the tunnel to disconnect/,
      );
    });

    it('fails when the client is not installed', async () => {
      const fake = createFakeRunner([{ match: 'warp-cli --version', exitCode: 127 }]);

      await expect(disconnect(fake.runner)).rejects.toThrow(/no tunnel to disconnect/);
      expect(fake.commandLines()).toEqual(['warp-cli --version']);
    });
  });

  it('writes the configuration before installing, so a fresh daemon reads it at startup', async () => {
    const order: string[] = [];
    const fake = createFakeRunner(HAPPY_PATH);

    await run({
      platform: 'linux',
      runner: (command, args, options) => {
        if (args[1] === 'install') {
          order.push('write-config');
        }
        return fake.runner(command, args, options);
      },
      inputs: INPUTS,
      install: () => {
        order.push('install-package');
        return Promise.resolve();
      },
      clock: fakeClock(),
    });

    expect(order).toEqual(['write-config', 'install-package']);
  });

  it.each([
    ['does not restart a daemon the fresh install started', true, false],
    ['starts an installed daemon that is stopped', false, true],
  ])('%s', async (_label, activeAfterInstall, restarted) => {
    let installed = false;
    const fake = createFakeRunner(HAPPY_PATH);

    await run({
      platform: 'linux',
      runner: (command, args, options) =>
        args.includes('is-active')
          ? Promise.resolve({
              exitCode: installed && activeAfterInstall ? 0 : 3,
              stdout: '',
              stderr: '',
            })
          : fake.runner(command, args, options),
      inputs: INPUTS,
      install: () => {
        installed = true;
        return Promise.resolve();
      },
      clock: fakeClock(),
    });

    expect(fake.commandLines().includes('sudo -n systemctl restart warp-svc')).toBe(restarted);
  });

  it('restarts an already-running daemon so it re-reads the new configuration', async () => {
    const fake = createFakeRunner([...HAPPY_PATH, { match: 'systemctl is-active', exitCode: 0 }]);

    await run({
      platform: 'linux',
      runner: fake.runner,
      inputs: INPUTS,
      install: () => Promise.resolve(),
      clock: fakeClock(),
    });

    expect(fake.commandLines()).toContain('sudo -n systemctl restart warp-svc');
  });

  it('stops after registration when connect is false', async () => {
    const fake = createFakeRunner(HAPPY_PATH);

    await run({
      platform: 'linux',
      runner: fake.runner,
      inputs: { ...INPUTS, connect: false },
      install: () => Promise.resolve(),
      clock: fakeClock(),
    });

    expect(fake.commandLines()).not.toContain('warp-cli --accept-tos connect');
  });

  it.each([
    ['a name', 'staging-vpc'],
    ['an ID', 'abcdef12-3456-4789-abcd-ef1234567890'],
  ])('resolves the requested virtual network from %s', async (_label, requested) => {
    const fake = simulatedClient();

    await run({
      platform: 'linux',
      runner: fake.runner,
      inputs: { ...INPUTS, virtualNetwork: requested },
      install: () => Promise.resolve(),
      clock: fakeClock(),
    });

    expect(fake.commandLines()).toContain(
      'warp-cli --accept-tos vnet abcdef12-3456-4789-abcd-ef1234567890',
    );
    // Selection is confirmed by listing again after the switch.
    expect(
      fake.commandLines().filter((line) => line === 'warp-cli --accept-tos vnet'),
    ).toHaveLength(2);
  });

  it('skips the switch when the tunnel is already on that network', async () => {
    const fake = createFakeRunner(HAPPY_PATH);

    await run({
      platform: 'linux',
      runner: fake.runner,
      inputs: { ...INPUTS, virtualNetwork: 'default' },
      install: () => Promise.resolve(),
      clock: fakeClock(),
    });

    expect(fake.commandLines().some((line) => /vnet \S/.test(line))).toBe(false);
  });

  it('fails at once when the requested network does not exist, listing the others only in the debug log', async () => {
    const written: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    const fake = createFakeRunner(HAPPY_PATH);

    await expect(
      run({
        platform: 'linux',
        runner: fake.runner,
        inputs: { ...INPUTS, virtualNetwork: 'staging' },
        install: () => Promise.resolve(),
        clock: fakeClock(),
      }),
    ).rejects.toThrow(/^No virtual network matches "staging"\. Re-run with debug logging enabled/);

    const debug = written.filter((line) => line.startsWith('::debug::'));
    expect(debug.join('')).toContain(
      'Available virtual networks: staging-vpc (abcdef12-3456-4789-abcd-ef1234567890), default (00000000-0000-4000-a000-000000000000).',
    );
    expect(written.filter((line) => !line.startsWith('::debug::')).join('')).not.toContain(
      'abcdef12-3456-4789-abcd-ef1234567890',
    );

    expect(
      fake.commandLines().filter((line) => line === 'warp-cli --accept-tos vnet'),
    ).toHaveLength(1);
  });

  it('says so plainly when the registration has no virtual networks at all', async () => {
    const fake = createFakeRunner([...HAPPY_PATH, { match: /--accept-tos vnet$/, stdout: '' }]);

    await expect(
      run({
        platform: 'linux',
        runner: fake.runner,
        inputs: { ...INPUTS, virtualNetwork: 'anything' },
        install: () => Promise.resolve(),
        clock: fakeClock(),
      }),
    ).rejects.toThrow(/The client reported no virtual networks for this registration\./);
  });

  it('registers explicitly, then fails clearly, when the device never registers', async () => {
    const fake = createFakeRunner([...HAPPY_PATH, { match: 'registration show', exitCode: 1 }]);

    await expect(
      run({
        platform: 'linux',
        runner: fake.runner,
        inputs: INPUTS,
        install: () => Promise.resolve(),
        clock: fakeClock(),
      }),
    ).rejects.toThrow(/waiting for the device to register with "example-team"/);

    expect(fake.commandLines()).toContain('warp-cli --accept-tos registration new');
  });

  it('carries on when the explicit registration lands', async () => {
    let registeredExplicitly = false;
    const fake = createFakeRunner(HAPPY_PATH);

    await run({
      platform: 'linux',
      runner: (command, args, options) => {
        if (args.includes('new')) {
          registeredExplicitly = true;
        }
        if (args.includes('show') && !registeredExplicitly) {
          return Promise.resolve({ exitCode: 1, stdout: '', stderr: '' });
        }
        return fake.runner(command, args, options);
      },
      inputs: INPUTS,
      install: () => Promise.resolve(),
      clock: fakeClock(),
    });

    expect(registeredExplicitly).toBe(true);
  });

  it('retries a connect that fails, as when the busy daemon times out an IPC call', async () => {
    let connects = 0;
    let connected = false;
    const fake = createFakeRunner(HAPPY_PATH);

    await run({
      platform: 'linux',
      runner: (command, args, options) => {
        if (args.includes('connect')) {
          connects += 1;
          if (connects === 1) {
            return Promise.reject(new Error('The IPC call hit a timeout'));
          }
          connected = true;
        }
        if (args.includes('status')) {
          return Promise.resolve({
            exitCode: 0,
            stdout: `Status update: ${connected ? 'Connected' : 'Disconnected'}`,
            stderr: '',
          });
        }
        return fake.runner(command, args, options);
      },
      inputs: { ...INPUTS, connectTimeoutMs: 60_000 },
      install: () => Promise.resolve(),
      clock: fakeClock(),
    });

    expect(connects).toBe(2);
  });

  it('warns when the tunnel contradicts an explicit protocol or post-quantum input', async () => {
    const written: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    const fake = createFakeRunner(HAPPY_PATH);

    await run({
      platform: 'linux',
      runner: fake.runner,
      inputs: {
        ...INPUTS,
        mdmConfig: {
          ...INPUTS.mdmConfig,
          warp_tunnel_protocol: 'wireguard',
          enable_post_quantum: false,
        },
      },
      install: () => Promise.resolve(),
      clock: fakeClock(),
    });

    const output = written.join('');
    expect(output).toContain('::set-output name=tunnel-protocol::MASQUE');
    expect(output).toMatch(
      /::warning::warp-tunnel-protocol is wireguard, but the client reports MASQUE/,
    );
    expect(output).toMatch(/::warning::enable-post-quantum is false/);
  });

  it('records the configuration before writing it, so cleanup runs however this step fails', async () => {
    const state = await captureSavedState();

    try {
      const fake = createFakeRunner(HAPPY_PATH);

      await expect(
        run({
          platform: 'linux',
          runner: fake.runner,
          inputs: INPUTS,
          install: () => Promise.reject(new Error('apt-get failed')),
          clock: fakeClock(),
        }),
      ).rejects.toThrow(/apt-get failed/);

      expect(await state.read()).toContain('configured');
    } finally {
      state.restore();
    }
  });

  it.each([
    ['a plainly disconnected client', 'Status update: Disconnected'],
    ['a missing registration', 'Status update: Disconnected\nReason: Registration Missing'],
  ])('issues connect for %s', async (_label, stdout) => {
    let statusCalls = 0;
    const fake = createFakeRunner(HAPPY_PATH);

    // Report the stalled state on the second status poll only, so the tunnel
    // still reaches Connected and the run completes.
    const runner: typeof fake.runner = (command, args, options) => {
      if (args.includes('--accept-tos') && args.includes('status')) {
        statusCalls += 1;
        if (statusCalls === 2) {
          fake.calls.push({
            commandLine: [command, ...args].join(' '),
            command,
            args: [...args],
            options,
          });
          return Promise.resolve({ exitCode: 0, stdout, stderr: '' });
        }
      }
      return fake.runner(command, args, options);
    };

    await run({
      platform: 'linux',
      runner,
      inputs: { ...INPUTS, connectTimeoutMs: 60_000 },
      install: () => Promise.resolve(),
      clock: fakeClock(),
    });

    const connects = fake.commandLines().filter((line) => line === 'warp-cli --accept-tos connect');
    expect(connects).toHaveLength(1);
  });

  it('writes a job summary when the runner provides one', async () => {
    const { mkdtemp, readFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');

    const summaryPath = join(await mkdtemp(join(tmpdir(), 'cf-one-summary-')), 'summary.md');
    await (await import('node:fs/promises')).writeFile(summaryPath, '');
    process.env['GITHUB_STEP_SUMMARY'] = summaryPath;

    try {
      const fake = createFakeRunner(HAPPY_PATH);

      await run({
        platform: 'linux',
        runner: fake.runner,
        inputs: INPUTS,
        install: () => Promise.resolve(),
        clock: fakeClock(),
      });

      const summary = await readFile(summaryPath, 'utf8');
      expect(summary).toContain('Cloudflare One client');
      expect(summary).toContain('2026.6.822.0');
      expect(summary).toContain('example-team');
      expect(summary).not.toContain('secret');
    } finally {
      delete process.env['GITHUB_STEP_SUMMARY'];
    }
  });

  it('carries on when the client version cannot be determined', async () => {
    const fake = createFakeRunner([...HAPPY_PATH, { match: 'warp-cli --version', exitCode: 127 }]);

    await expect(
      run({
        platform: 'linux',
        runner: fake.runner,
        inputs: { ...INPUTS, connect: false },
        install: () => Promise.resolve(),
        clock: fakeClock(),
      }),
    ).resolves.toBeUndefined();
  });
});
