import { describe, expect, it } from 'vitest';

import {
  requireCodename,
  assertDebianFamily,
  parseOsRelease,
  readOsRelease,
  toDownloadArchitecture,
} from '../../src/client/distro.js';

const UBUNTU_2404 = [
  'PRETTY_NAME="Ubuntu 24.04.1 LTS"',
  'NAME="Ubuntu"',
  'VERSION_ID="24.04"',
  'VERSION="24.04.1 LTS (Noble Numbat)"',
  'VERSION_CODENAME=noble',
  'ID=ubuntu',
  'ID_LIKE=debian',
  'UBUNTU_CODENAME=noble',
].join('\n');

describe('parseOsRelease', () => {
  it('reads the fields the installer depends on', () => {
    expect(parseOsRelease(UBUNTU_2404)).toEqual({
      id: 'ubuntu',
      idLike: ['debian'],
      versionCodename: 'noble',
      prettyName: 'Ubuntu 24.04.1 LTS',
    });
  });

  it('splits a multi-valued ID_LIKE', () => {
    expect(parseOsRelease('ID=rocky\nID_LIKE="rhel centos fedora"').idLike).toEqual([
      'rhel',
      'centos',
      'fedora',
    ]);
  });

  it('ignores comments, blank lines and malformed entries', () => {
    expect(parseOsRelease('# a comment\n\nID=debian\ngarbage\n').id).toBe('debian');
  });

  it('strips single as well as double quotes', () => {
    expect(parseOsRelease("ID='fedora'").id).toBe('fedora');
  });

  it('reports missing optional fields as undefined rather than empty strings', () => {
    const parsed = parseOsRelease('ID=debian');

    expect(parsed.versionCodename).toBeUndefined();
    expect(parsed.prettyName).toBeUndefined();
  });
});

describe('assertDebianFamily', () => {
  it.each([
    ['ubuntu', [] as string[]],
    ['debian', []],
    ['linuxmint', ['ubuntu']],
    ['raspbian', ['debian']],
  ])('accepts %s', (id, idLike) => {
    expect(() => {
      assertDebianFamily({ id, idLike });
    }).not.toThrow();
  });

  it.each([
    ['fedora', [] as string[]],
    ['rhel', []],
    ['rocky', ['rhel', 'centos', 'fedora']],
    ['alpine', []],
  ])('rejects %s, which this action does not install on', (id, idLike) => {
    expect(() => {
      assertDebianFamily({ id, idLike });
    }).toThrow(/installs on Debian and Ubuntu only/);
  });

  it('names the distribution it rejected', () => {
    expect(() => {
      assertDebianFamily({ id: 'alpine', idLike: [], prettyName: 'Alpine Linux' });
    }).toThrow(/Unsupported Linux distribution "Alpine Linux"/);
  });
});

describe('toDownloadArchitecture', () => {
  it('maps dpkg names onto Cloudflare download segments', () => {
    expect(toDownloadArchitecture('amd64')).toBe('intel');
    expect(toDownloadArchitecture('arm64')).toBe('arm');
  });

  it('explains the fallback when it cannot name an architecture', () => {
    expect(() => toDownloadArchitecture('riscv64')).toThrow(
      /Cannot build a download URL for architecture "riscv64".*version: latest/s,
    );
  });
});

describe('requireCodename', () => {
  const ubuntu = (versionCodename: string) => ({
    id: 'ubuntu',
    idLike: ['debian'],
    versionCodename,
  });

  it.each(['bookworm', 'trixie', 'jammy', 'noble', 'resolute'])('returns %s', (codename) => {
    expect(requireCodename(ubuntu(codename))).toBe(codename);
  });

  it('returns a codename it has never heard of, leaving the verdict to apt', () => {
    expect(requireCodename(ubuntu('some-future-release'))).toBe('some-future-release');
  });

  it('rejects a missing codename, because the URL cannot be built without one', () => {
    expect(() => requireCodename({ id: 'ubuntu', idLike: [] })).toThrow(
      /Could not determine the distribution codename/,
    );
    expect(() => requireCodename(ubuntu(''))).toThrow(
      /Could not determine the distribution codename/,
    );
  });
});

describe('readOsRelease', () => {
  it('explains why detection failed when the file cannot be read', async () => {
    await expect(readOsRelease('/nonexistent/os-release')).rejects.toThrow(
      /Could not read \/nonexistent\/os-release, so the Linux distribution could not be identified/,
    );
  });
});
