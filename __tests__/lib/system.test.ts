import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isServiceActive, removeRootFile, restartService } from '../../src/lib/system.js';
import { createFakeRunner } from '../helpers/fake-runner.js';
import { stubUid } from '../helpers/uid.js';

beforeEach(() => {
  stubUid(1001);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('isServiceActive', () => {
  it('is true when systemctl reports the unit as active', async () => {
    const fake = createFakeRunner([{ match: 'systemctl is-active', exitCode: 0 }]);

    await expect(isServiceActive(fake.runner, 'warp-svc')).resolves.toBe(true);
    expect(fake.commandLines()).toEqual(['systemctl is-active --quiet warp-svc']);
  });

  it('is false when the unit is inactive or systemd is absent', async () => {
    const fake = createFakeRunner([{ match: 'systemctl is-active', exitCode: 1 }]);

    await expect(isServiceActive(fake.runner, 'warp-svc')).resolves.toBe(false);
  });
});

describe('restartService', () => {
  it('restarts the unit with elevated privileges', async () => {
    const fake = createFakeRunner();

    await restartService(fake.runner, 'warp-svc');

    expect(fake.commandLines()).toEqual(['sudo -n systemctl restart warp-svc']);
  });
});

describe('removeRootFile', () => {
  it('is idempotent', async () => {
    const fake = createFakeRunner();

    await removeRootFile(fake.runner, '/etc/example.conf');

    expect(fake.commandLines()).toEqual(['sudo -n rm -f /etc/example.conf']);
  });
});
