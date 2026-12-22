import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { StateKey } from '../../src/state.js';

/** Clears the state the post step reads, so tests start from nothing. */
export function clearState(): void {
  for (const key of Object.values(StateKey)) {
    Reflect.deleteProperty(process.env, `STATE_${key}`);
  }
}

export function setState(values: Readonly<Record<string, string>>): void {
  for (const [key, value] of Object.entries(values)) {
    process.env[`STATE_${key}`] = value;
  }
}

/**
 * Points GITHUB_STATE at an empty file, so a test can read what
 * `core.saveState` wrote. It never sets `STATE_*` in the saving process.
 */
export async function captureSavedState(): Promise<{
  read: () => Promise<string>;
  restore: () => void;
}> {
  const path = join(await mkdtemp(join(tmpdir(), 'cf-one-state-')), 'state.txt');
  await writeFile(path, '');
  process.env['GITHUB_STATE'] = path;

  return {
    read: () => readFile(path, 'utf8'),
    restore: () => {
      Reflect.deleteProperty(process.env, 'GITHUB_STATE');
    },
  };
}
