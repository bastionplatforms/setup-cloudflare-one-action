import * as core from '@actions/core';

import { ACTION_INPUTS } from './action-io.js';
import { isSecretMdmKey, MDM_PARAMETERS, type MdmParameter } from './mdm-parameters.js';
import type { PlistDict, PlistValue } from '../lib/plist.js';

/** Defaults live in {@link ACTION_INPUTS}, which also generates `action.yml`. */
const ACTION_INPUT_DEFAULTS = new Map<string, string>(
  ACTION_INPUTS.flatMap((input) =>
    input.default === undefined ? [] : [[input.name, input.default] as [string, string]],
  ),
);

function read(source: InputSource, name: string): string {
  const raw = source.get(name).trim();
  return raw === '' ? (ACTION_INPUT_DEFAULTS.get(name) ?? '') : raw;
}

const TRUTHY = new Set(['true', 'yes', '1']);
const FALSY = new Set(['false', 'no', '0']);

/** Indirection over `@actions/core` so the parser can be unit tested. */
export interface InputSource {
  readonly get: (name: string) => string;
  readonly setSecret: (value: string) => void;
  readonly warning: (message: string) => void;
}

export const coreInputSource: InputSource = {
  get: (name) => core.getInput(name),
  setSecret: (value) => {
    core.setSecret(value);
  },
  warning: (message) => {
    core.warning(message);
  },
};

/** What the action does; see the `mode` input. */
export type ActionMode = 'all' | 'install' | 'connect' | 'disconnect';

const MODES: readonly ActionMode[] = ['all', 'install', 'connect', 'disconnect'];

/** `mode: install` reads nothing but the version. */
export interface InstallInputs {
  readonly mode: 'install';
  readonly version: string;
}

/** `mode: disconnect` reads nothing else. */
export interface DisconnectInputs {
  readonly mode: 'disconnect';
}

export interface ClientInputs {
  readonly mode: 'all' | 'connect';
  /** Team name, written to `mdm.xml` and shown in the job summary. */
  readonly organization: string;
  /** Ordered MDM keys and values destined for `mdm.xml`. */
  readonly mdmConfig: PlistDict;
  /** Ignored when `mode` is `connect`. */
  readonly version: string;
  readonly connect: boolean;
  /** Virtual network to route through, given as either an ID or a name. */
  readonly virtualNetwork: string | undefined;
  readonly registrationTimeoutMs: number;
  readonly connectTimeoutMs: number;
  readonly cleanup: boolean;
}

export type ActionInputs = InstallInputs | DisconnectInputs | ClientInputs;

export class InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InputError';
  }
}

function parseBoolean(name: string, raw: string): boolean {
  const normalized = raw.trim().toLowerCase();

  if (TRUTHY.has(normalized)) {
    return true;
  }

  if (FALSY.has(normalized)) {
    return false;
  }

  throw new InputError(`Input "${name}" must be true or false, but was "${raw}".`);
}

function parseInteger(
  name: string,
  raw: string,
  bounds: { min?: number; max?: number } = {},
): number {
  const trimmed = raw.trim();

  if (!/^-?\d+$/.test(trimmed)) {
    throw new InputError(`Input "${name}" must be a whole number, but was "${raw}".`);
  }

  const value = Number.parseInt(trimmed, 10);

  if (bounds.min !== undefined && value < bounds.min) {
    throw new InputError(`Input "${name}" must be at least ${bounds.min}, but was ${value}.`);
  }

  if (bounds.max !== undefined && value > bounds.max) {
    throw new InputError(`Input "${name}" must be at most ${bounds.max}, but was ${value}.`);
  }

  return value;
}

function parseMdmValue(parameter: MdmParameter, raw: string): PlistValue {
  switch (parameter.type) {
    case 'boolean':
      return parseBoolean(parameter.input, raw);

    case 'integer':
      return parseInteger(parameter.input, raw, parameter);

    case 'string': {
      const value = raw.trim();

      if (parameter.allowed !== undefined && !parameter.allowed.includes(value)) {
        throw new InputError(
          `Input "${parameter.input}" must be one of ${parameter.allowed.join(', ')}, but was "${value}".`,
        );
      }

      return value;
    }
  }
}

/**
 * Parses `additional-mdm-config`. Only the JSON shape is checked here;
 * collisions with dedicated inputs are resolved in {@link readInputs}.
 */
export function parseAdditionalConfig(raw: string): PlistDict {
  const trimmed = raw.trim();

  if (trimmed === '') {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // The parser's message quotes the input, which may hold a secret.
    throw new InputError('Input "additional-mdm-config" must be valid JSON.');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new InputError('Input "additional-mdm-config" must be a JSON object.');
  }

  const result: Record<string, PlistValue> = {};

  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === 'string' || typeof value === 'boolean') {
      result[key] = value;
      continue;
    }

    if (typeof value === 'number' && Number.isSafeInteger(value)) {
      result[key] = value;
      continue;
    }

    throw new InputError(
      `Input "additional-mdm-config" key "${key}" must be a string, boolean or whole number.`,
    );
  }

  return result;
}

function parseMode(raw: string): ActionMode {
  const mode = MODES.find((candidate) => candidate === raw.trim().toLowerCase());
  if (mode === undefined) {
    throw new InputError(`Input "mode" must be one of ${MODES.join(', ')}, but was "${raw}".`);
  }
  return mode;
}

/**
 * Warns about inputs the caller set that the chosen mode does not read. The
 * runner fills in `action.yml` defaults, so only a value that differs from its
 * default counts as set.
 */
function warnIgnored(source: InputSource, mode: ActionMode, names: readonly string[]): void {
  const ignored = names.filter((name) => {
    const value = source.get(name).trim();
    return value !== '' && value !== ACTION_INPUT_DEFAULTS.get(name);
  });
  if (ignored.length > 0) {
    source.warning(
      `Ignoring ${ignored.map((name) => `"${name}"`).join(', ')} because mode is ${mode}.`,
    );
  }
}

/** The inputs `mode: install` and `mode: disconnect` ignore. */
const CLIENT_INPUT_NAMES = [
  ...MDM_PARAMETERS.map((parameter) => parameter.input),
  ...ACTION_INPUTS.map((input) => input.name).filter(
    (name) => name !== 'mode' && name !== 'version',
  ),
];

/** Reads, validates and normalizes every workflow input. */
export function readInputs(source: InputSource = coreInputSource): ActionInputs {
  const mode = parseMode(read(source, 'mode'));

  if (mode === 'install') {
    warnIgnored(source, mode, CLIENT_INPUT_NAMES);
    return { mode, version: read(source, 'version') };
  }

  if (mode === 'disconnect') {
    warnIgnored(source, mode, [...CLIENT_INPUT_NAMES, 'version']);
    return { mode };
  }

  if (mode === 'connect') {
    warnIgnored(source, mode, ['version']);
  }

  return readClientInputs(source, mode);
}

function readClientInputs(source: InputSource, mode: ClientInputs['mode']): ClientInputs {
  const mdmConfig: Record<string, PlistValue> = {};
  const suppliedBy = new Map<string, string>();

  for (const parameter of MDM_PARAMETERS) {
    const raw = source.get(parameter.input);
    const supplied = raw.trim() !== '';
    const effective = supplied ? raw : (parameter.default ?? '');

    if (effective.trim() === '') {
      if (parameter.required === true) {
        throw new InputError(`Input "${parameter.input}" is required.`);
      }
      continue;
    }

    if (supplied) {
      suppliedBy.set(parameter.key, parameter.input);
    }

    if (isSecretMdmKey(parameter.key)) {
      source.setSecret(effective.trim());
    }

    mdmConfig[parameter.key] = parseMdmValue(parameter, effective);
  }

  // The escape hatch may set any MDM key, including one whose dedicated input
  // the caller left alone. It may not contradict one the caller did set.
  for (const [key, value] of Object.entries(
    parseAdditionalConfig(source.get('additional-mdm-config')),
  )) {
    const parameter = MDM_PARAMETERS.find((candidate) => candidate.key === key);
    const expected = parameter?.type === 'integer' ? 'number' : parameter?.type;
    if (expected !== undefined && typeof value !== expected) {
      throw new InputError(
        `Input "additional-mdm-config" key "${key}" must be ${parameter?.type === 'integer' ? 'an integer' : `a ${parameter?.type ?? ''}`}, but was ${JSON.stringify(value)}.`,
      );
    }

    const input = suppliedBy.get(key);
    if (input !== undefined) {
      throw new InputError(
        `Input "additional-mdm-config" sets "${key}", which is also set by the "${input}" input. ` +
          'Remove one of them.',
      );
    }

    if (typeof value === 'string' && isSecretMdmKey(key)) {
      source.setSecret(value);
    }

    mdmConfig[key] = value;
  }

  // Cloudflare documents post-quantum as requiring MASQUE but not what the
  // client does when both are set the other way, so warn rather than guess.
  if (
    mdmConfig['enable_post_quantum'] === true &&
    mdmConfig['warp_tunnel_protocol'] === 'wireguard'
  ) {
    source.warning(
      'enable_post_quantum is true but warp_tunnel_protocol is wireguard. Post-quantum key agreement requires MASQUE, ' +
        'so the tunnel will likely not use it. Set warp-tunnel-protocol to masque, or leave it unset for the Cloudflare default.',
    );
  }

  const organization = mdmConfig['organization'];
  if (typeof organization !== 'string' || organization === '') {
    throw new InputError('Input "organization" is required.');
  }

  // Resolved against `warp-cli vnet` at run time; only the registered client
  // knows which networks exist.
  const virtualNetwork = read(source, 'virtual-network');

  return {
    mode,
    organization,
    mdmConfig,
    version: read(source, 'version'),
    connect: parseBoolean('connect', read(source, 'connect')),
    virtualNetwork: virtualNetwork === '' ? undefined : virtualNetwork,
    registrationTimeoutMs:
      parseInteger('registration-timeout', read(source, 'registration-timeout'), { min: 1 }) * 1000,
    connectTimeoutMs:
      parseInteger('connect-timeout', read(source, 'connect-timeout'), { min: 1 }) * 1000,
    cleanup: parseBoolean('cleanup', read(source, 'cleanup')),
  };
}
