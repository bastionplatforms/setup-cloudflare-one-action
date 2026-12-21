import * as core from '@actions/core';

import {
  runElevated,
  type CommandOptions,
  type CommandResult,
  type CommandRunner,
} from '../lib/exec.js';

export const WARP_CLI = 'warp-cli';
export const WARP_SERVICE_UNIT = 'warp-svc';

/** Without this the CLI blocks on a terms-of-service prompt. */
const GLOBAL_FLAGS = ['--accept-tos'];

/**
 * Upper bound on a single `warp-cli` call. A wedged daemon can leave one
 * hanging, which would otherwise stall the step until the job times out.
 */
const COMMAND_TIMEOUT_MS = 30_000;

/** The exit status a shell uses for a command it cannot find. */
const COMMAND_NOT_FOUND = 127;

/** What `registration delete` reports when there is nothing to delete. */
const MISSING_REGISTRATION = /Missing registration/i;

export interface VirtualNetwork {
  readonly id: string;
  readonly name: string;
  readonly comment: string;
  readonly isDefault: boolean;
}

export interface VirtualNetworkList {
  /** ID the tunnel is currently routing through, if the CLI reported one. */
  readonly selectedId: string | undefined;
  readonly networks: readonly VirtualNetwork[];
}

export interface WarpStatus {
  /** Connection state as reported by the client, for example `Connected`. */
  readonly state: string | undefined;
  /** Explanation the client attaches to a non-connected state. */
  readonly reason: string | undefined;
  readonly connected: boolean;
}

/** Extracts the version from `warp-cli --version` output. */
export function parseVersion(output: string): string | undefined {
  return /\b(\d+(?:\.\d+){2,3})\b/.exec(output)?.[1];
}

/**
 * Parses `warp-cli settings`, whose lines read `(source)<TAB>Label: value`.
 * The source tag may be followed by any whitespace.
 * Returns the first-line value of each label; indented continuation lines,
 * such as split tunnel entries, are ignored.
 */
export function parseSettings(output: string): ReadonlyMap<string, string> {
  const settings = new Map<string, string>();

  for (const line of output.split('\n')) {
    const match = /^(?:\([^)]*\)\s+)?([^\s(][^:]*?):\s?(.*?)\s*$/.exec(line);
    if (match?.[1] !== undefined && !settings.has(match[1])) {
      settings.set(match[1], match[2] ?? '');
    }
  }

  return settings;
}

/** True when `warp-cli registration show` output names a device. */
export function parseRegistered(output: string): boolean {
  return /^Device ID: [0-9a-f-]{36}$/m.test(output);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Parses `warp-cli vnet` output.
 *
 * The CLI prints a `Currently selected:` line followed by indented records
 * separated by blank lines:
 *
 * ```text
 * Currently selected: 00000000-0000-4000-a000-000000000000
 *
 * Virtual Networks:
 *   ID: 11111111-1111-4111-a111-111111111111
 *   Name: dev-vpc
 *   Comment: Tunnel virtual network for dev
 *   Default: false
 * ```
 *
 * An `ID:` line opens a record, so a missing field yields a partial record
 * rather than derailing the list.
 */
export function parseVirtualNetworks(output: string): VirtualNetworkList {
  const networks: VirtualNetwork[] = [];
  let selectedId: string | undefined;
  let current: { id: string; name: string; comment: string; isDefault: boolean } | undefined;

  const finish = (): void => {
    if (current !== undefined) {
      networks.push(current);
      current = undefined;
    }
  };

  for (const line of output.split('\n')) {
    const field = /^\s*([A-Za-z ]+):\s?(.*?)\s*$/.exec(line);
    if (field === null) {
      continue;
    }

    const [, label = '', value = ''] = field;

    switch (label.trim().toLowerCase()) {
      case 'currently selected':
        selectedId = value === '' ? undefined : value;
        break;
      case 'id':
        finish();
        current = { id: value, name: '', comment: '', isDefault: false };
        break;
      case 'name':
        if (current !== undefined) {
          current.name = value;
        }
        break;
      case 'comment':
        if (current !== undefined) {
          current.comment = value;
        }
        break;
      case 'default':
        if (current !== undefined) {
          current.isDefault = value.toLowerCase() === 'true';
        }
        break;
      default:
        break;
    }
  }

  finish();

  return { selectedId, networks };
}

/** Finds a virtual network by ID (case-insensitive) or name (exact). */
export function findVirtualNetwork(
  networks: readonly VirtualNetwork[],
  idOrName: string,
): VirtualNetwork | undefined {
  if (UUID.test(idOrName)) {
    return networks.find((network) => network.id.toLowerCase() === idOrName.toLowerCase());
  }

  return networks.find((network) => network.name === idOrName);
}

/** Interprets `warp-cli status` output. */
export function parseStatus(output: string): WarpStatus {
  const state = /^\s*Status update:\s*(.+?)\s*$/m.exec(output)?.[1];
  const reason = /^\s*Reason:\s*(.+?)\s*$/m.exec(output)?.[1];

  return {
    state,
    reason,
    connected: state?.toLowerCase() === 'connected',
  };
}

/** Thin, typed wrapper around the `warp-cli` binary. */
export class WarpCli {
  constructor(private readonly runner: CommandRunner) {}

  /**
   * False only when `warp-cli` is not on PATH. A call that fails or times out
   * counts as installed, so cleanup still tries to deregister.
   */
  async isInstalled(): Promise<boolean> {
    try {
      const result = await this.runner(WARP_CLI, ['--version'], {
        ignoreReturnCode: true,
        silent: true,
        timeoutMs: COMMAND_TIMEOUT_MS,
      });
      return result.exitCode !== COMMAND_NOT_FOUND;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ENOENT';
    }
  }

  /** Installed client version, or `undefined` when it cannot be determined. */
  async version(): Promise<string | undefined> {
    // A missing binary fails to launch rather than exiting non-zero.
    const result = await this.runner(WARP_CLI, ['--version'], {
      ignoreReturnCode: true,
      silent: true,
      timeoutMs: COMMAND_TIMEOUT_MS,
    }).catch(() => undefined);

    return result?.exitCode === 0 ? parseVersion(result.stdout) : undefined;
  }

  /**
   * The client's merged settings. Run quietly, because `warp-cli settings`
   * prints the full configuration, including internal network details.
   */
  async settings(): Promise<ReadonlyMap<string, string>> {
    return parseSettings((await this.run(['settings'], { silent: true })).stdout);
  }

  /** True once the daemon reports a device registration. */
  async isRegistered(): Promise<boolean> {
    const result = await this.run(['registration', 'show'], {
      ignoreReturnCode: true,
      silent: true,
    });

    return result.exitCode === 0 && parseRegistered(result.stdout);
  }

  /** Registers explicitly, for when the daemon has not registered from `mdm.xml`. */
  async register(): Promise<void> {
    await this.run(['registration', 'new']);
  }

  async status(): Promise<WarpStatus> {
    return parseStatus((await this.run(['status'], { silent: true })).stdout);
  }

  async connect(): Promise<void> {
    await this.run(['connect']);
  }

  async disconnect(): Promise<void> {
    await this.run(['disconnect']);
  }

  /**
   * Removes the device registration, freeing its seat in the organization.
   * Succeeds when there is no registration to remove.
   */
  async deleteRegistration(): Promise<void> {
    const result = await runElevated(
      this.runner,
      WARP_CLI,
      [...GLOBAL_FLAGS, 'registration', 'delete'],
      { ignoreReturnCode: true, timeoutMs: COMMAND_TIMEOUT_MS },
    );

    const output = `${result.stdout}\n${result.stderr}`;
    if (result.exitCode !== 0 && !MISSING_REGISTRATION.test(output)) {
      throw new Error(
        `warp-cli registration delete exited with ${result.exitCode}: ${result.stderr.trim()}`,
      );
    }
  }

  /**
   * Lists the virtual networks available to this registration. Run quietly,
   * because the names and comments describe internal network topology.
   */
  async listVirtualNetworks(): Promise<VirtualNetworkList> {
    const output = (await this.run(['vnet'], { silent: true })).stdout;
    core.debug(`warp-cli vnet:\n${output}`);
    return parseVirtualNetworks(output);
  }

  /** Switches the tunnel onto a virtual network by ID. */
  async setVirtualNetwork(virtualNetworkId: string): Promise<void> {
    await this.run(['vnet', virtualNetworkId]);
  }

  /** True once the daemon is answering commands. */
  async isDaemonReady(): Promise<boolean> {
    const result = await this.run(['status'], { ignoreReturnCode: true, silent: true });
    return result.exitCode === 0;
  }

  private run(args: readonly string[], options?: CommandOptions): Promise<CommandResult> {
    return this.runner(WARP_CLI, [...GLOBAL_FLAGS, ...args], {
      timeoutMs: COMMAND_TIMEOUT_MS,
      ...options,
    });
  }
}
