import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runElevated, type CommandRunner } from './exec.js';

/** Scratch directory for staging files before they are installed as root. */
function stagingRoot(): string {
  return process.env['RUNNER_TEMP'] ?? tmpdir();
}

export interface RootFile {
  readonly destination: string;
  readonly content: string;
  /** Octal mode string, for example `0600`. */
  readonly mode: string;
}

/**
 * Writes a root-owned file. The content is staged in a private temporary
 * directory and moved with `install`, which sets owner, group and mode in one
 * step, so the file is never world-readable at its final path.
 */
export async function writeRootFile(runner: CommandRunner, file: RootFile): Promise<void> {
  const directory = await mkdtemp(join(stagingRoot(), 'cf-one-'));
  const staged = join(directory, randomUUID());

  try {
    await writeFile(staged, file.content, { encoding: 'utf8', mode: 0o600 });

    // `-D` creates missing parent directories in the same call.
    await runElevated(runner, 'install', [
      '-D',
      '-m',
      file.mode,
      '-o',
      'root',
      '-g',
      'root',
      staged,
      file.destination,
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Deletes a root-owned file, tolerating its absence. */
export async function removeRootFile(runner: CommandRunner, path: string): Promise<void> {
  await runElevated(runner, 'rm', ['-f', path]);
}

/** True when the named systemd unit is currently active. */
export async function isServiceActive(runner: CommandRunner, unit: string): Promise<boolean> {
  const result = await runner('systemctl', ['is-active', '--quiet', unit], {
    ignoreReturnCode: true,
    silent: true,
  });

  return result.exitCode === 0;
}

/** Restarts a systemd unit. */
export async function restartService(runner: CommandRunner, unit: string): Promise<void> {
  await runElevated(runner, 'systemctl', ['restart', unit]);
}
