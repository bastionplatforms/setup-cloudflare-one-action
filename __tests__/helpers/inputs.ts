import type { InputSource } from '../../src/inputs/read-inputs.js';

/** Builds an `InputSource` from a plain record, mirroring `core.getInput`. */
export function inputSource(values: Readonly<Record<string, string>>): InputSource & {
  secrets: string[];
  warnings: string[];
} {
  const secrets: string[] = [];
  const warnings: string[] = [];

  return {
    get: (name) => values[name] ?? '',
    setSecret: (value) => {
      secrets.push(value);
    },
    warning: (message) => {
      warnings.push(message);
    },
    secrets,
    warnings,
  };
}
