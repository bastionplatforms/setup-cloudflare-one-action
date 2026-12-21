import { readFile } from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  describeMdmConfig,
  MDM_CONFIG_PATH,
  removeMdmConfig,
  writeMdmConfig,
} from '../../src/client/mdm-config.js';
import { createFakeRunner } from '../helpers/fake-runner.js';
import { stubUid } from '../helpers/uid.js';

const CONFIG = {
  organization: 'example-team',
  auth_client_id: 'client-id',
  auth_client_secret: 'super-secret',
  onboarding: false,
};

beforeEach(() => {
  stubUid(1001);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('describeMdmConfig', () => {
  it('redacts secret values so the summary is safe to log', () => {
    const description = describeMdmConfig(CONFIG);

    expect(description).toContain('auth_client_secret = ***');
    expect(description).not.toContain('super-secret');
  });

  it('redacts secret-looking keys that arrived through additional-mdm-config', () => {
    // Those keys are not modeled, so their name is the only signal available.
    const description = describeMdmConfig({
      some_new_token: 'tok_abc',
      vendor_password: 'hunter2',
      onboarding: false,
    });

    expect(description).toContain('some_new_token = ***');
    expect(description).toContain('vendor_password = ***');
    expect(description).not.toContain('tok_abc');
    expect(description).not.toContain('hunter2');
  });

  it('shows non-secret values verbatim', () => {
    expect(describeMdmConfig(CONFIG)).toContain('organization = example-team');
    expect(describeMdmConfig(CONFIG)).toContain('onboarding = false');
  });
});

describe('writeMdmConfig', () => {
  it('installs the file as root-only so other processes cannot read the token', async () => {
    const fake = createFakeRunner();

    await expect(writeMdmConfig(fake.runner, CONFIG)).resolves.toBe(MDM_CONFIG_PATH);

    const installCall = fake.calls[0];
    expect(fake.calls).toHaveLength(1);
    expect(installCall?.command).toBe('sudo');
    expect(installCall?.args.slice(0, 9)).toEqual([
      '-n',
      'install',
      '-D',
      '-m',
      '0600',
      '-o',
      'root',
      '-g',
      'root',
    ]);
    expect(installCall?.args.at(-1)).toBe(MDM_CONFIG_PATH);
  });

  it('never puts the secret on a command line', async () => {
    const fake = createFakeRunner();

    await writeMdmConfig(fake.runner, CONFIG);

    expect(fake.commandLines().join('\n')).not.toContain('super-secret');
  });

  it('stages the rendered document before installing it', async () => {
    let staged: string | undefined;

    const fake = createFakeRunner();
    const runner: typeof fake.runner = async (command, args, options) => {
      if (command === 'sudo' && args[1] === 'install') {
        const source = args.at(-2);
        if (source !== undefined) {
          staged = await readFile(source, 'utf8');
        }
      }
      return fake.runner(command, args, options);
    };

    await writeMdmConfig(runner, CONFIG);

    expect(staged).toBe(
      [
        '<dict>',
        '  <key>organization</key>',
        '  <string>example-team</string>',
        '  <key>auth_client_id</key>',
        '  <string>client-id</string>',
        '  <key>auth_client_secret</key>',
        '  <string>super-secret</string>',
        '  <key>onboarding</key>',
        '  <false/>',
        '</dict>',
        '',
      ].join('\n'),
    );
  });

  it('cleans up the staging directory even when the install fails', async () => {
    const fake = createFakeRunner([{ match: 'install -D -m 0600', exitCode: 1 }]);
    let source: string | undefined;

    const runner: typeof fake.runner = (command, args, options) => {
      if (command === 'sudo' && args[1] === 'install') {
        source = args.at(-2);
      }
      return fake.runner(command, args, options);
    };

    await expect(writeMdmConfig(runner, CONFIG)).rejects.toThrow();
    await expect(readFile(source ?? '', 'utf8')).rejects.toThrow(/ENOENT/);
  });
});

describe('removeMdmConfig', () => {
  it('deletes the file and tolerates it being gone already', async () => {
    const fake = createFakeRunner();

    await removeMdmConfig(fake.runner);

    expect(fake.commandLines()).toEqual([`sudo -n rm -f ${MDM_CONFIG_PATH}`]);
  });
});
