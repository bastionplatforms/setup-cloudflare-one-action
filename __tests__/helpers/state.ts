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
