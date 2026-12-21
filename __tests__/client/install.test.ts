import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OsRelease } from '../../src/client/distro.js';
import {
  APT_KEYRING_PATH,
  APT_SOURCES_PATH,
  installClient,
  PACKAGE_NAME,
} from '../../src/client/install.js';
import { createFakeRunner } from '../helpers/fake-runner.js';
import { stubUid } from '../helpers/uid.js';

const UBUNTU: OsRelease = {
  id: 'ubuntu',
  idLike: ['debian'],
  versionCodename: 'noble',
  prettyName: 'Ubuntu 24.04 LTS',
};

/** Stands in for `@actions/tool-cache`, returning a real on-disk path. */
async function fakeDownloader(contents = ''): Promise<(url: string) => Promise<string>> {
  const directory = await mkdtemp(join(tmpdir(), 'cf-one-test-'));
  const path = join(directory, 'downloaded');
  await writeFile(path, contents);

  return () => Promise.resolve(path);
}

beforeEach(() => {
  stubUid(1001);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('installClient', () => {
  it('configures the Cloudflare apt repository and installs the package', async () => {
    const fake = createFakeRunner([{ match: 'dpkg --print-architecture', stdout: 'amd64\n' }]);

    await expect(
      installClient({
        runner: fake.runner,
        version: 'latest',
        osRelease: UBUNTU,
        download: await fakeDownloader(),
      }),
    ).resolves.toBeUndefined();

    const lines = fake.commandLines();

    expect(lines.some((line) => line.includes(`--dearmor --output ${APT_KEYRING_PATH}`))).toBe(
      true,
    );
    expect(lines.some((line) => line.includes(`install -D -m 0644 -o root -g root`))).toBe(true);
    expect(lines.some((line) => line.endsWith(APT_SOURCES_PATH))).toBe(true);
    expect(lines).toContain(
      'sudo -n apt-get -o DPkg::Lock::Timeout=-1 -o Acquire::Retries=3 update',
    );
    expect(lines).toContain(
      `sudo -n apt-get -o DPkg::Lock::Timeout=-1 -o Acquire::Retries=3 install -y --no-install-recommends ${PACKAGE_NAME}`,
    );
  });

  it('pins the repository entry to the runner architecture and release', async () => {
    const fake = createFakeRunner([{ match: 'dpkg --print-architecture', stdout: 'arm64\n' }]);
    const written: string[] = [];

    await installClient({
      runner: async (command, args, options) => {
        // `sudo -n install ...` is the coreutils command, not `apt-get install`.
        if (command === 'sudo' && args[1] === 'install') {
          const source = args.at(-2);
          if (source !== undefined) {
            written.push(await readFile(source, 'utf8'));
          }
        }
        return fake.runner(command, args, options);
      },
      version: 'latest',
      osRelease: UBUNTU,
      download: await fakeDownloader(),
    });

    expect(written[0]).toBe(
      `deb [arch=arm64 signed-by=${APT_KEYRING_PATH}] https://pkg.cloudflareclient.com/ noble main\n`,
    );
  });

  it('installs a pinned version from the download service rather than the repository', async () => {
    const fake = createFakeRunner([{ match: 'dpkg --print-architecture', stdout: 'arm64\n' }]);
    const requested: string[] = [];

    await installClient({
      runner: fake.runner,
      version: '2026.6.822.0',
      osRelease: UBUNTU,
      download: (url, destination) => {
        requested.push(url);
        return Promise.resolve(destination ?? '');
      },
    });

    expect(requested).toEqual([
      'https://downloads.cloudflareclient.com/v1/download/noble-arm/version/2026.6.822.0',
    ]);
    expect(fake.commandLines().some((line) => line.includes('pkg.cloudflareclient.com'))).toBe(
      false,
    );
    // apt-get installs a local file only when its name ends in `.deb`.
    expect(fake.commandLines().at(-1)).toMatch(
      /install -y --no-install-recommends \/\S+\/cloudflare-warp_2026\.6\.822\.0\.deb$/,
    );
  });

  it('installs on a release it has never heard of, letting apt be the judge', async () => {
    // apt is the authority on which releases have a repository.
    const fake = createFakeRunner([{ match: 'dpkg --print-architecture', stdout: 'amd64\n' }]);
    const written: string[] = [];

    await expect(
      installClient({
        runner: async (command, args, options) => {
          if (command === 'sudo' && args[1] === 'install') {
            const source = args.at(-2);
            if (source !== undefined) {
              written.push(await readFile(source, 'utf8'));
            }
          }
          return fake.runner(command, args, options);
        },
        version: 'latest',
        osRelease: { ...UBUNTU, versionCodename: 'some-future-release' },
        download: await fakeDownloader(),
      }),
    ).resolves.toBeUndefined();

    expect(written[0]).toContain(' some-future-release main');
  });

  it('points at the Cloudflare repository when apt cannot find a release file', async () => {
    const fake = createFakeRunner([
      { match: 'dpkg --print-architecture', stdout: 'amd64\n' },
      { match: 'apt-get -o DPkg::Lock::Timeout=-1 -o Acquire::Retries=3 update', exitCode: 100 },
    ]);

    await expect(
      installClient({
        runner: fake.runner,
        version: 'latest',
        osRelease: { ...UBUNTU, versionCodename: 'some-future-release' },
        download: await fakeDownloader(),
      }),
    ).rejects.toThrow(
      /Cloudflare may not publish packages for "some-future-release" yet.*pkg\.cloudflareclient\.com/s,
    );
  });

  it('suppresses the man-db trigger, which dominates install time on a runner', async () => {
    const fake = createFakeRunner([{ match: 'dpkg --print-architecture', stdout: 'amd64\n' }]);

    await installClient({
      runner: fake.runner,
      version: 'latest',
      osRelease: UBUNTU,
      download: await fakeDownloader(),
    });

    expect(fake.commandLines().some((line) => line.includes('man-db/auto-update'))).toBe(true);
  });

  it('continues when the man-db trigger cannot be suppressed', async () => {
    const fake = createFakeRunner([
      { match: 'dpkg --print-architecture', stdout: 'amd64\n' },
      { match: 'man-db', exitCode: 1 },
    ]);

    await expect(
      installClient({
        runner: fake.runner,
        version: 'latest',
        osRelease: UBUNTU,
        download: await fakeDownloader(),
      }),
    ).resolves.toBeUndefined();
  });

  it('falls back to the distribution id when there is no pretty name', async () => {
    const fake = createFakeRunner([{ match: 'dpkg --print-architecture', stdout: 'amd64\n' }]);

    await expect(
      installClient({
        runner: fake.runner,
        version: 'latest',
        osRelease: { id: 'debian', idLike: [], versionCodename: 'trixie' },
        download: await fakeDownloader(),
      }),
    ).resolves.toBeUndefined();
  });

  it('refuses a release with no Cloudflare repository before touching apt', async () => {
    const fake = createFakeRunner();

    await expect(
      installClient({
        runner: fake.runner,
        version: 'latest',
        osRelease: { id: 'ubuntu', idLike: ['debian'], prettyName: 'Ubuntu (no codename)' },
        download: await fakeDownloader(),
      }),
    ).rejects.toThrow(/Could not determine the distribution codename/);

    expect(fake.calls).toEqual([]);
  });

  it('refuses a distribution outside the Debian family', async () => {
    const fake = createFakeRunner();

    await expect(
      installClient({
        runner: fake.runner,
        version: 'latest',
        osRelease: { id: 'fedora', idLike: [], prettyName: 'Fedora 44' },
        download: await fakeDownloader(),
      }),
    ).rejects.toThrow(/installs on Debian and Ubuntu only/);

    expect(fake.calls).toEqual([]);
  });
});
