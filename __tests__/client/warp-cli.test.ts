import { describe, expect, it } from 'vitest';

import {
  findVirtualNetwork,
  parseRegistered,
  parseSettings,
  parseStatus,
  parseVersion,
  parseVirtualNetworks,
  WarpCli,
} from '../../src/client/warp-cli.js';
import { createFakeRunner } from '../helpers/fake-runner.js';

describe('parseVersion', () => {
  it('reads the version out of the CLI banner', () => {
    expect(parseVersion('warp-cli 2026.6.822.0')).toBe('2026.6.822.0');
  });

  it('handles a three-component version', () => {
    expect(parseVersion('warp-cli 2024.6.415')).toBe('2024.6.415');
  });

  it('returns undefined when there is no version to find', () => {
    expect(parseVersion('command not found')).toBeUndefined();
  });
});

/** Excerpt of real `warp-cli settings` output, with organization details replaced. */
const SETTINGS_OUTPUT = [
  'Merged configuration:',
  '(not set)\tCompliance Environment: Normal',
  '(network policy)\tWARP tunnel protocol: MASQUE',
  '(not set)\tMASQUE Protocol Settings: ',
  '  HTTP Version: MASQUE (HTTP/3 with HTTP/2 fallback)',
  '(network policy)\tPost-quantum support for MASQUE: Enabled (downgrades allowed)',
  '(network policy)\tExclude mode, with hosts/ips:',
  '  10.0.0.0/8',
  '(network policy)\tSupport URL: ',
  '(local policy)\tOrganization: example-team',
].join('\n');

describe('parseSettings', () => {
  const settings = parseSettings(SETTINGS_OUTPUT);

  it('reads values behind a source tag', () => {
    expect(settings.get('WARP tunnel protocol')).toBe('MASQUE');
    expect(settings.get('Post-quantum support for MASQUE')).toBe('Enabled (downgrades allowed)');
    expect(settings.get('Organization')).toBe('example-team');
  });

  it('keeps empty values', () => {
    expect(settings.get('Support URL')).toBe('');
  });

  it('ignores indented continuation lines', () => {
    expect(settings.has('HTTP Version')).toBe(false);
    expect([...settings.values()]).not.toContain('10.0.0.0/8');
  });

  it('reads lines without a source tag', () => {
    expect(parseSettings('Organization: example-team').get('Organization')).toBe('example-team');
  });
});

describe('parseRegistered', () => {
  it('recognizes a registration by its device ID', () => {
    expect(
      parseRegistered('Account type: Team\nDevice ID: 0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e'),
    ).toBe(true);
  });

  it.each(['', 'Error: Missing registration', 'Device ID: not-a-uuid'])('rejects %j', (output) => {
    expect(parseRegistered(output)).toBe(false);
  });
});

describe('parseStatus', () => {
  it('recognizes a connected tunnel', () => {
    const status = parseStatus('Status update: Connected');

    expect(status.connected).toBe(true);
    expect(status.state).toBe('Connected');
    expect(status.reason).toBeUndefined();
  });

  it('captures the reason for a disconnected tunnel', () => {
    const status = parseStatus('Status update: Disconnected\nReason: Registration Missing');

    expect(status.connected).toBe(false);
    expect(status.state).toBe('Disconnected');
    expect(status.reason).toBe('Registration Missing');
  });

  it('does not treat unrelated output as connected', () => {
    expect(parseStatus('Unable to connect to CloudflareWARP daemon').connected).toBe(false);
  });
});

/** Real `warp-cli vnet` output. */
const VNET_OUTPUT = `Currently selected: 00000000-0000-4000-a000-000000000000

Virtual Networks:
  ID: 11111111-1111-4111-a111-111111111111
  Name: dev-vpc
  Comment: Tunnel virtual network for dev
  Default: false

  ID: 22222222-2222-4222-a222-222222222222
  Name: prod-vpc
  Comment: Tunnel virtual network for prod
  Default: false

  ID: abcdef12-3456-4789-abcd-ef1234567890
  Name: staging-vpc
  Comment: Tunnel virtual network for staging
  Default: false

  ID: 00000000-0000-4000-a000-000000000000
  Name: default
  Comment: 
  Default: true
`;

describe('parseVirtualNetworks', () => {
  it('reads every network from real CLI output', () => {
    const { networks } = parseVirtualNetworks(VNET_OUTPUT);

    expect(networks).toHaveLength(4);
    expect(networks[0]).toEqual({
      id: '11111111-1111-4111-a111-111111111111',
      name: 'dev-vpc',
      comment: 'Tunnel virtual network for dev',
      isDefault: false,
    });
  });

  it('reads the currently selected network', () => {
    expect(parseVirtualNetworks(VNET_OUTPUT).selectedId).toBe(
      '00000000-0000-4000-a000-000000000000',
    );
  });

  it('marks the default network', () => {
    const { networks } = parseVirtualNetworks(VNET_OUTPUT);

    expect(networks.filter((network) => network.isDefault).map((network) => network.name)).toEqual([
      'default',
    ]);
  });

  it('handles an empty comment without swallowing the next field', () => {
    const last = parseVirtualNetworks(VNET_OUTPUT).networks.at(-1);

    expect(last?.comment).toBe('');
    expect(last?.isDefault).toBe(true);
  });

  it('returns nothing useful rather than throwing on unexpected output', () => {
    expect(parseVirtualNetworks('')).toEqual({ selectedId: undefined, networks: [] });
    expect(parseVirtualNetworks('Unable to connect to daemon')).toEqual({
      selectedId: undefined,
      networks: [],
    });
  });

  it('ignores record fields that appear before any ID', () => {
    const output = ['  Name: orphan', '  Default: true', '  ID: 1', '  Name: real'].join('\n');
    const { networks } = parseVirtualNetworks(output);

    expect(networks).toEqual([{ id: '1', name: 'real', comment: '', isDefault: false }]);
  });

  it('treats an empty selection value as no selection', () => {
    expect(parseVirtualNetworks('Currently selected:').selectedId).toBeUndefined();
  });

  it('tolerates a missing selection line', () => {
    const output = ['Virtual Networks:', '  ID: 1', '  Name: only', '  Default: true'].join('\n');

    expect(parseVirtualNetworks(output).selectedId).toBeUndefined();
    expect(parseVirtualNetworks(output).networks).toHaveLength(1);
  });
});

describe('findVirtualNetwork', () => {
  const { networks } = parseVirtualNetworks(VNET_OUTPUT);

  it('matches by name', () => {
    expect(findVirtualNetwork(networks, 'staging-vpc')?.id).toBe(
      'abcdef12-3456-4789-abcd-ef1234567890',
    );
  });

  it('matches by id, ignoring case', () => {
    expect(findVirtualNetwork(networks, 'ABCDEF12-3456-4789-ABCD-EF1234567890')?.name).toBe(
      'staging-vpc',
    );
  });

  it('matches names exactly, because case distinguishes two networks', () => {
    expect(findVirtualNetwork(networks, 'Staging-VPC')).toBeUndefined();
  });

  it('returns undefined for something that is neither', () => {
    expect(findVirtualNetwork(networks, 'staging')).toBeUndefined();
  });
});

describe('WarpCli', () => {
  it('passes --accept-tos so the CLI never blocks on a prompt', async () => {
    const fake = createFakeRunner([{ match: 'status', stdout: 'Status update: Connected' }]);

    await new WarpCli(fake.runner).status();

    expect(fake.commandLines()).toEqual(['warp-cli --accept-tos status']);
  });

  it('keeps settings output out of the log because it contains the whole config', async () => {
    const fake = createFakeRunner([{ match: 'settings', stdout: SETTINGS_OUTPUT }]);

    const settings = await new WarpCli(fake.runner).settings();

    expect(settings.get('WARP tunnel protocol')).toBe('MASQUE');
    expect(fake.findCall('settings')?.options?.silent).toBe(true);
  });

  it('reports a registration only when registration show names a device', async () => {
    const registered = createFakeRunner([
      { match: 'registration show', stdout: 'Device ID: 0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e' },
    ]);
    const missing = createFakeRunner([
      { match: 'registration show', exitCode: 1, stderr: 'Missing registration' },
    ]);

    await expect(new WarpCli(registered.runner).isRegistered()).resolves.toBe(true);
    await expect(new WarpCli(missing.runner).isRegistered()).resolves.toBe(false);
  });

  it('registers explicitly without elevation', async () => {
    const fake = createFakeRunner();

    await new WarpCli(fake.runner).register();

    expect(fake.commandLines()).toEqual(['warp-cli --accept-tos registration new']);
  });

  it('deletes the registration with elevated privileges', async () => {
    const fake = createFakeRunner();

    await new WarpCli(fake.runner).deleteRegistration();

    expect(fake.commandLines()).toEqual(['sudo -n warp-cli --accept-tos registration delete']);
  });

  it('bounds every warp-cli call with a timeout', async () => {
    const fake = createFakeRunner([{ match: '--version', stdout: 'warp-cli 2026.6.822.0' }]);
    const warp = new WarpCli(fake.runner);

    await warp.version();
    await warp.status().catch(() => undefined);
    await warp.deleteRegistration();

    expect(fake.calls.map((call) => call.options?.timeoutMs)).toEqual([30_000, 30_000, 30_000]);
  });

  it('reports why a registration could not be deleted', async () => {
    const fake = createFakeRunner([
      { match: 'registration delete', exitCode: 1, stderr: 'The IPC call hit a timeout' },
    ]);

    await expect(new WarpCli(fake.runner).deleteRegistration()).rejects.toThrow(
      'The IPC call hit a timeout',
    );
  });

  it('switches virtual network by id', async () => {
    const fake = createFakeRunner();

    await new WarpCli(fake.runner).setVirtualNetwork('11111111-1111-4111-a111-111111111111');

    expect(fake.commandLines()).toEqual([
      'warp-cli --accept-tos vnet 11111111-1111-4111-a111-111111111111',
    ]);
  });

  it('lists virtual networks quietly, because the names describe internal topology', async () => {
    const fake = createFakeRunner([{ match: '--accept-tos vnet', stdout: VNET_OUTPUT }]);

    const list = await new WarpCli(fake.runner).listVirtualNetworks();

    expect(list.networks).toHaveLength(4);
    expect(fake.findCall('vnet')?.options?.silent).toBe(true);
  });

  it('reports the daemon as not ready while the CLI cannot reach it', async () => {
    const fake = createFakeRunner([{ match: 'status', exitCode: 1 }]);

    await expect(new WarpCli(fake.runner).isDaemonReady()).resolves.toBe(false);
  });

  it('reports the version, or undefined when the binary is missing', async () => {
    const present = createFakeRunner([{ match: '--version', stdout: 'warp-cli 2026.6.822.0' }]);
    const absent = createFakeRunner([{ match: '--version', exitCode: 127 }]);

    await expect(new WarpCli(present.runner).version()).resolves.toBe('2026.6.822.0');
    await expect(new WarpCli(absent.runner).version()).resolves.toBeUndefined();
  });
});
