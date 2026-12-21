import * as core from '@actions/core';

/** State handed from the main step to the post step, which runs separately. */
export const StateKey = {
  /** Set before `mdm.xml` is written; from then on the client may register. */
  Configured: 'configured',
  /** Mirrors the `cleanup` input into the post step. */
  Cleanup: 'cleanup',
} as const;

export function getBooleanState(key: string): boolean {
  return core.getState(key) === 'true';
}
