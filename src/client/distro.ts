import { readFile } from 'node:fs/promises';

import { errorMessage } from '../lib/errors.js';

/** Subset of `/etc/os-release` this action cares about. */
export interface OsRelease {
  readonly id: string;
  readonly idLike: readonly string[];
  readonly versionCodename?: string;
  readonly prettyName?: string;
}

export const OS_RELEASE_PATH = '/etc/os-release';

/**
 * Maps a `dpkg` architecture to the segment `downloads.cloudflareclient.com`
 * uses in its URLs. Only consulted on the pinned-version path; `latest` goes
 * through apt, which speaks `dpkg` names directly.
 */
const DOWNLOAD_ARCHITECTURES: Readonly<Record<string, string>> = {
  amd64: 'intel',
  arm64: 'arm',
};

/**
 * Parses the shell-style `key=value` format of `/etc/os-release`.
 *
 * @see https://www.freedesktop.org/software/systemd/man/latest/os-release.html
 */
export function parseOsRelease(content: string): OsRelease {
  const fields = new Map<string, string>();

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      continue;
    }

    const separator = trimmed.indexOf('=');
    if (separator === -1) {
      continue;
    }

    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();

    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }

    fields.set(key, value);
  }

  const idLike = fields.get('ID_LIKE');
  const versionCodename = fields.get('VERSION_CODENAME');
  const prettyName = fields.get('PRETTY_NAME');

  return {
    id: fields.get('ID') ?? '',
    idLike: idLike === undefined ? [] : idLike.split(/\s+/).filter((entry) => entry !== ''),
    ...(versionCodename !== undefined && { versionCodename }),
    ...(prettyName !== undefined && { prettyName }),
  };
}

/** Reads and parses `/etc/os-release`. */
export async function readOsRelease(path: string = OS_RELEASE_PATH): Promise<OsRelease> {
  try {
    return parseOsRelease(await readFile(path, 'utf8'));
  } catch (error) {
    throw new Error(
      `Could not read ${path}, so the Linux distribution could not be identified: ${errorMessage(
        error,
      )}`,
      { cause: error },
    );
  }
}

/** Rejects distributions outside the Debian family. */
export function assertDebianFamily(osRelease: OsRelease): void {
  const identifiers = [osRelease.id, ...osRelease.idLike].map((entry) => entry.toLowerCase());

  if (identifiers.some((entry) => entry === 'debian' || entry === 'ubuntu')) {
    return;
  }

  throw new Error(
    `Unsupported Linux distribution "${osRelease.prettyName ?? osRelease.id}". ` +
      'This action installs on Debian and Ubuntu only. ' +
      'Track other distributions at https://github.com/bastionplatforms/setup-cloudflare-one-action/issues.',
  );
}

/** Translates a `dpkg` architecture into the segment used by download URLs. */
export function toDownloadArchitecture(dpkgArchitecture: string): string {
  const architecture = DOWNLOAD_ARCHITECTURES[dpkgArchitecture];

  if (architecture === undefined) {
    throw new Error(
      `Cannot build a download URL for architecture "${dpkgArchitecture}": this action only knows Cloudflare's URL naming for ${Object.keys(DOWNLOAD_ARCHITECTURES).join(' and ')}. ` +
        'Install with `version: latest` instead, which goes through the package repository and needs no such mapping.',
    );
  }

  return architecture;
}

/**
 * The release codename, which the apt sources entry and the download URL are
 * both built from. Whether Cloudflare publishes for it is left to apt.
 */
export function requireCodename(osRelease: OsRelease): string {
  const codename = osRelease.versionCodename;

  if (codename === undefined || codename === '') {
    throw new Error(
      `Could not determine the distribution codename from ${OS_RELEASE_PATH}. ` +
        'The apt repository and package URL are both built from VERSION_CODENAME, so it must be set.',
    );
  }

  return codename;
}
