import { vi } from 'vitest';

/**
 * Pins the effective uid so privilege-escalation assertions do not depend on
 * who happens to be running the test suite.
 */
export function stubUid(uid: number): void {
  vi.spyOn(process, 'getuid').mockReturnValue(uid);
}
