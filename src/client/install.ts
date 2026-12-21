import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as core from '@actions/core';
import { downloadTool } from '@actions/tool-cache';

import {
  assertDebianFamily,
  readOsRelease,
  requireCodename,
  toDownloadArchitecture,
  type OsRelease,
} from './distro.js';
import { errorMessage } from '../lib/errors.js';
import { runElevated, type CommandRunner } from '../lib/exec.js';
import { writeRootFile } from '../lib/system.js';

export const PACKAGE_NAME = 'cloudflare-warp';
export const PACKAGE_REPOSITORY_URL = 'https://pkg.cloudflareclient.com/';
export const PUBLIC_KEY_URL = 'https://pkg.cloudflareclient.com/pubkey.gpg';
export const DOWNLOAD_BASE_URL = 'https://downloads.cloudflareclient.com/v1/download';

export const APT_KEYRING_PATH = '/usr/share/keyrings/cloudflare-warp-archive-keyring.gpg';
export const APT_SOURCES_PATH = '/etc/apt/sources.list.d/cloudflare-client.list';

/** Wait for whatever else holds the dpkg lock, and retry transient download failures. */
const APT_LOCK_TIMEOUT = ['-o', 'DPkg::Lock::Timeout=-1', '-o', 'Acquire::Retries=3'];

/** Sentinel meaning "whatever the Cloudflare repository currently serves". */
export const LATEST_VERSION = 'latest';

/** Fetches a URL to a local path. Injected so tests do not reach the network. */
type Downloader = (url: string, destination?: string) => Promise<string>;

export interface InstallOptions {
  readonly runner: CommandRunner;
  /** Exact client version, or `latest` to track the repository. */
  readonly version: string;
  readonly download?: Downloader;
  readonly osRelease?: OsRelease;
}

/**
 * Installs the Cloudflare One client with `apt-get`.
 *
 * `latest` installs from Cloudflare's package repository. A pinned version is
 * fetched from their download service, which is where older builds stay
 * addressable.
 */
export async function installClient(options: InstallOptions): Promise<void> {
  const { runner, version } = options;
  const osRelease = options.osRelease ?? (await readOsRelease());

  assertDebianFamily(osRelease);
  const codename = requireCodename(osRelease);
  const download = options.download ?? downloadTool;

  core.info(
    `Detected ${osRelease.prettyName ?? osRelease.id} (${codename}), installing ${PACKAGE_NAME} ${version}.`,
  );

  await disableManDbRebuild(runner);

  if (version !== LATEST_VERSION) {
    const packagePath = await downloadPackage(runner, download, codename, version);

    await runElevated(runner, 'apt-get', [...APT_LOCK_TIMEOUT, 'update']);
    await installPackage(runner, packagePath);
    return;
  }

  await configureAptRepository(runner, download, codename);

  // Only the repository path can fail for want of a published release.
  await withRepositoryHint(codename, async () => {
    await runElevated(runner, 'apt-get', [...APT_LOCK_TIMEOUT, 'update']);
    await installPackage(runner, PACKAGE_NAME);
  });
}

async function installPackage(runner: CommandRunner, target: string): Promise<void> {
  await runElevated(runner, 'apt-get', [
    ...APT_LOCK_TIMEOUT,
    'install',
    '-y',
    '--no-install-recommends',
    target,
  ]);
}

/**
 * Appends a pointer to Cloudflare's repository listing when an apt command
 * fails, which apt cannot know to suggest.
 */
async function withRepositoryHint<T>(codename: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    const message = errorMessage(error);

    throw new Error(
      `${message}\nIf apt reports a missing Release file, Cloudflare may not publish packages for "${codename}" yet. ` +
        'Check https://pkg.cloudflareclient.com/ for the releases it serves.',
      { cause: error },
    );
  }
}

async function downloadPackage(
  runner: CommandRunner,
  download: Downloader,
  codename: string,
  version: string,
): Promise<string> {
  const architecture = toDownloadArchitecture(await detectDpkgArchitecture(runner));
  const url = `${DOWNLOAD_BASE_URL}/${codename}-${architecture}/version/${version}`;

  core.info(`Downloading ${PACKAGE_NAME} ${version} from ${url}`);

  // apt-get treats an argument as a local package only if it ends in `.deb`.
  return download(
    url,
    join(process.env['RUNNER_TEMP'] ?? tmpdir(), `${PACKAGE_NAME}_${version}.deb`),
  );
}

async function configureAptRepository(
  runner: CommandRunner,
  download: Downloader,
  codename: string,
): Promise<void> {
  const architecture = await detectDpkgArchitecture(runner);
  const publicKeyPath = await download(PUBLIC_KEY_URL);

  // Reading the key from a file keeps it out of a shell pipeline.
  await runElevated(runner, 'gpg', [
    '--batch',
    '--yes',
    '--dearmor',
    '--output',
    APT_KEYRING_PATH,
    publicKeyPath,
  ]);

  await writeRootFile(runner, {
    destination: APT_SOURCES_PATH,
    mode: '0644',
    content: `deb [arch=${architecture} signed-by=${APT_KEYRING_PATH}] ${PACKAGE_REPOSITORY_URL} ${codename} main\n`,
  });
}

async function detectDpkgArchitecture(runner: CommandRunner): Promise<string> {
  const result = await runner('dpkg', ['--print-architecture'], { silent: true });
  return result.stdout.trim();
}

/**
 * Skips man page regeneration during `apt-get install`. The `man-db` trigger
 * dominates install time on a runner and nothing there reads man pages.
 */
async function disableManDbRebuild(runner: CommandRunner): Promise<void> {
  await runElevated(runner, 'sh', [
    '-c',
    "echo 'set man-db/auto-update false' | debconf-communicate >/dev/null",
  ]).catch(() => {
    core.debug('Could not disable man-db auto-update; continuing.');
  });

  await runElevated(runner, 'rm', ['-f', '/var/lib/man-db/auto-update']).catch(() => {
    core.debug('Could not remove the man-db auto-update marker; continuing.');
  });
}
