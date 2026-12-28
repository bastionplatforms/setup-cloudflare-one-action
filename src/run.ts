import * as core from '@actions/core';

import { errorMessage } from './lib/errors.js';
import { runCommand, type CommandRunner } from './lib/exec.js';
import { installClient } from './client/install.js';
import {
  readInputs,
  type ActionInputs,
  type ClientInputs,
  type InstallInputs,
} from './inputs/read-inputs.js';
import { MDM_CONFIG_PATH, writeMdmConfig } from './client/mdm-config.js';
import { StateKey } from './state.js';
import { isServiceActive, restartService } from './lib/system.js';
import {
  findVirtualNetwork,
  WarpCli,
  WARP_SERVICE_UNIT,
  type VirtualNetwork,
  type WarpStatus,
} from './client/warp-cli.js';
import { defaultClock, TimeoutError, waitFor, waitUntil, type WaitClock } from './lib/wait.js';

/** Milliseconds the daemon is given to start answering after a restart. */
const DAEMON_READY_TIMEOUT_MS = 60_000;

/** Milliseconds to wait for a registration after falling back to `registration new`. */
const EXPLICIT_REGISTRATION_TIMEOUT_MS = 30_000;

/** Milliseconds to keep trying to take the tunnel down with `mode: disconnect`. */
const DISCONNECT_TIMEOUT_MS = 60_000;

/** `warp-cli settings` labels for the tunnel protocol and post-quantum state. */
const TUNNEL_PROTOCOL_SETTING = 'WARP tunnel protocol';
const POST_QUANTUM_SETTING = 'Post-quantum support for MASQUE';

export interface RunOptions {
  readonly runner?: CommandRunner;
  readonly inputs?: ActionInputs;
  /** Overridable so the orchestration can be tested off a Linux host. */
  readonly platform?: NodeJS.Platform;
  /** Overridable so tests do not install packages. */
  readonly install?: (options: { runner: CommandRunner; version: string }) => Promise<unknown>;
  /** Overridable so tests can poll on virtual time. */
  readonly clock?: WaitClock;
}

/**
 * Installs, configures and (by default) connects the Cloudflare One client.
 * `mode` narrows this to installing only, or to configuring and connecting a
 * client that is already installed, or makes it disconnect the tunnel instead.
 */
export async function run(options: RunOptions = {}): Promise<void> {
  assertLinux(options.platform ?? process.platform);

  const runner = options.runner ?? runCommand;
  const inputs = options.inputs ?? readInputs();
  const install = options.install ?? installClient;
  const clock = options.clock ?? defaultClock;
  const warp = new WarpCli(runner);

  if (inputs.mode === 'install') {
    await installOnly(warp, runner, install, inputs);
    return;
  }

  if (inputs.mode === 'disconnect') {
    await disconnectOnly(warp, clock);
    return;
  }

  // Checked before anything is written, so a broken image leaves nothing to
  // clean up.
  if (inputs.mode === 'connect' && !(await warp.isInstalled())) {
    throw new Error(
      'The Cloudflare One client is not installed, and mode is connect, which does not install it. ' +
        'Install it into the runner image with mode: install, or use mode: all.',
    );
  }

  // A running daemon will not notice a new mdm.xml until it restarts; a fresh
  // install reads the file when it first starts.
  const serviceWasRunning = await isServiceActive(runner, WARP_SERVICE_UNIT);

  // Saved before mdm.xml exists: from then on the daemon may register, and the
  // post step must try to delete that registration however this step ends.
  core.saveState(StateKey.Cleanup, String(inputs.cleanup));
  core.saveState(StateKey.Configured, 'true');

  await core.group('Write managed configuration', () => writeMdmConfig(runner, inputs.mdmConfig));

  if (inputs.mode === 'all') {
    await core.group('Install the Cloudflare One client', async () => {
      await install({ runner, version: inputs.version });
    });
  }

  // A running daemon must restart to read the new mdm.xml; an installed but
  // stopped one must be started.
  if (serviceWasRunning || !(await isServiceActive(runner, WARP_SERVICE_UNIT))) {
    await core.group('Restart the client daemon', () => restartService(runner, WARP_SERVICE_UNIT));
  }

  const version = await warp.version();
  if (version !== undefined) {
    core.info(`Cloudflare One client ${version} is installed.`);
  }
  core.setOutput('version', version ?? '');
  core.setOutput('mdm-config-path', MDM_CONFIG_PATH);

  await core.group('Wait for device registration', async () => {
    await waitForDaemon(warp, clock);
    await waitForRegistration(warp, inputs, clock);
    core.info('Device registered.');
  });

  if (!inputs.connect) {
    core.info('Skipping connection because the connect input is false.');
    core.setOutput('connected', 'false');
    core.setOutput('virtual-network-id', '');
    await writeSummary(inputs, version, false);
    return;
  }

  await core.group('Connect', async () => {
    const status = await waitForConnection(warp, inputs, clock);
    core.info(`Tunnel is up: ${status.state ?? 'Connected'}.`);
  });

  const requestedNetwork = inputs.virtualNetwork;
  let selectedNetwork: VirtualNetwork | undefined;

  if (requestedNetwork !== undefined) {
    selectedNetwork = await core.group('Select virtual network', async () => {
      const network = await selectVirtualNetwork(warp, requestedNetwork, inputs, clock);
      await waitForConnection(warp, inputs, clock);
      return network;
    });
  }

  await reportTunnelSettings(warp, inputs);

  core.setOutput('connected', 'true');
  core.setOutput('virtual-network-id', selectedNetwork?.id ?? '');
  await writeSummary(inputs, version, true, selectedNetwork);
}

/**
 * Installs the client and nothing else: no `mdm.xml`, no registration, and no
 * state, so the post step has nothing to undo.
 */
async function installOnly(
  warp: WarpCli,
  runner: CommandRunner,
  install: NonNullable<RunOptions['install']>,
  inputs: InstallInputs,
): Promise<void> {
  await core.group('Install the Cloudflare One client', async () => {
    await install({ runner, version: inputs.version });
  });

  const version = await warp.version();
  if (version !== undefined) {
    core.info(`Cloudflare One client ${version} is installed.`);
  }
  core.setOutput('version', version ?? '');
  core.setOutput('connected', 'false');
}

/**
 * Takes the tunnel down and nothing else. The registration and `mdm.xml` stay
 * for the post step of the step that connected, and no state is saved, so this
 * step's own post step does nothing. Fails if the tunnel does not go down,
 * since later steps may rely on it.
 */
async function disconnectOnly(warp: WarpCli, clock: WaitClock): Promise<void> {
  if (!(await warp.isInstalled())) {
    throw new Error(
      'The Cloudflare One client is not installed, so there is no tunnel to disconnect.',
    );
  }

  await core.group('Disconnect', async () => {
    await waitUntil(
      async () => {
        if (isTunnelDown(await warp.status())) {
          return true;
        }
        await warp.disconnect();
        return isTunnelDown(await warp.status());
      },
      {
        description: 'the tunnel to disconnect',
        timeoutMs: DISCONNECT_TIMEOUT_MS,
        intervalMs: 1000,
        clock,
        onRetry: (attempt) => {
          core.debug(`Tunnel not confirmed down yet (attempt ${attempt}).`);
        },
      },
    );
    core.info('Tunnel is down.');
  });

  core.setOutput('connected', 'false');
}

/**
 * Waits for the registration the daemon creates from `mdm.xml`. If none
 * appears, registers explicitly and waits again; `registration new` fails when
 * the daemon registered in the meantime, so the second wait decides success.
 */
async function waitForRegistration(
  warp: WarpCli,
  inputs: ClientInputs,
  clock: WaitClock,
): Promise<void> {
  const options = {
    description: `the device to register with "${inputs.organization}"`,
    clock,
    onRetry: (attempt: number) => {
      core.debug(`Registration not visible yet (attempt ${attempt}).`);
    },
  };

  try {
    await waitUntil(() => warp.isRegistered(), {
      ...options,
      timeoutMs: inputs.registrationTimeoutMs,
    });
    return;
  } catch (error) {
    if (!(error instanceof TimeoutError)) {
      throw error;
    }
  }

  core.info('No registration appeared from mdm.xml; registering explicitly.');
  await warp.register().catch((error: unknown) => {
    core.info(
      `registration new failed (${errorMessage(error)}); checking for a registration anyway.`,
    );
  });

  await waitUntil(() => warp.isRegistered(), {
    ...options,
    timeoutMs: EXPLICIT_REGISTRATION_TIMEOUT_MS,
  });
}

/**
 * Resolves a name or ID against the client's own list and switches to it,
 * retrying until `warp-cli vnet` reports it as selected, since the daemon
 * refuses commands while busy. A name the list lacks fails immediately. The
 * networks that do exist go to the debug log only, since job logs may be public.
 */
async function selectVirtualNetwork(
  warp: WarpCli,
  requested: string,
  inputs: ClientInputs,
  clock: WaitClock,
): Promise<VirtualNetwork> {
  let switched = false;

  const result = await waitFor<VirtualNetwork | { readonly missing: string }>(
    async () => {
      const { selectedId, networks } = await warp.listVirtualNetworks();

      // An empty list may just mean the client is still settling.
      if (networks.length === 0) {
        throw new Error('The client reported no virtual networks for this registration.');
      }

      const network = findVirtualNetwork(networks, requested);
      if (network === undefined) {
        core.debug(
          `Available virtual networks: ${networks
            .map((entry) => `${entry.name} (${entry.id})`)
            .join(', ')}.`,
        );
        return {
          missing: `No virtual network matches "${requested}". Re-run with debug logging enabled to list the available networks.`,
        };
      }

      if (selectedId?.toLowerCase() === network.id.toLowerCase()) {
        core.info(
          `${switched ? 'Switched to' : 'Already routing through'} "${network.name}" (${network.id}).`,
        );
        return network;
      }

      await warp.setVirtualNetwork(network.id);
      switched = true;
      return undefined;
    },
    {
      description: `virtual network "${requested}" to be selected`,
      timeoutMs: inputs.connectTimeoutMs,
      clock,
    },
  );

  if ('missing' in result) {
    throw new Error(result.missing);
  }

  return result;
}

/**
 * Exposes the tunnel protocol and post-quantum settings the connected client
 * reports, and warns when either contradicts an input the caller set. Never
 * fails: the lines may be absent from other client versions.
 */
async function reportTunnelSettings(warp: WarpCli, inputs: ClientInputs): Promise<void> {
  let settings: ReadonlyMap<string, string>;
  try {
    settings = await warp.settings();
  } catch (error) {
    core.debug(`Could not read the client settings: ${errorMessage(error)}`);
    return;
  }

  const protocol = settings.get(TUNNEL_PROTOCOL_SETTING);
  const postQuantum = settings.get(POST_QUANTUM_SETTING);

  core.setOutput('tunnel-protocol', protocol ?? '');
  core.setOutput('post-quantum', postQuantum ?? '');
  core.info(
    `Tunnel protocol: ${protocol ?? 'not reported'}. Post-quantum: ${postQuantum ?? 'not reported'}.`,
  );

  const requestedProtocol = inputs.mdmConfig['warp_tunnel_protocol'];
  if (
    typeof requestedProtocol === 'string' &&
    protocol !== undefined &&
    protocol.toLowerCase() !== requestedProtocol.toLowerCase()
  ) {
    core.warning(
      `warp-tunnel-protocol is ${requestedProtocol}, but the client reports ${protocol}.`,
    );
  }

  const requestedPostQuantum = inputs.mdmConfig['enable_post_quantum'];
  if (
    typeof requestedPostQuantum === 'boolean' &&
    postQuantum !== undefined &&
    postQuantum.toLowerCase().startsWith('enabled') !== requestedPostQuantum
  ) {
    core.warning(
      `enable-post-quantum is ${String(requestedPostQuantum)}, but the client reports "${postQuantum}".`,
    );
  }
}

function assertLinux(platform: NodeJS.Platform): void {
  if (platform !== 'linux') {
    throw new Error(
      `This action supports Linux runners only, but the runner reports "${platform}". ` +
        'macOS and Windows support is tracked in the project README.',
    );
  }
}

async function waitForDaemon(warp: WarpCli, clock: WaitClock): Promise<void> {
  await waitUntil(() => warp.isDaemonReady(), {
    description: `the ${WARP_SERVICE_UNIT} daemon to accept commands`,
    timeoutMs: DAEMON_READY_TIMEOUT_MS,
    intervalMs: 1000,
    clock,
    onRetry: (attempt) => {
      core.debug(`Daemon not ready yet (attempt ${attempt}).`);
    },
  });
}

/**
 * Waits for a connected tunnel, issuing `connect` whenever the client reports
 * a disconnected state, which it holds until asked again. A failed `connect`
 * or `status`, such as an IPC timeout from a busy daemon, is retried.
 */
async function waitForConnection(
  warp: WarpCli,
  inputs: ClientInputs,
  clock: WaitClock,
): Promise<WarpStatus> {
  return waitFor(
    async () => {
      const status = await warp.status();

      if (status.connected) {
        return status;
      }

      if (isTunnelDown(status)) {
        await warp.connect();
      }

      return undefined;
    },
    {
      description: 'the tunnel to connect',
      timeoutMs: inputs.connectTimeoutMs,
      clock,
      onRetry: (attempt) => {
        core.debug(`Tunnel not connected yet (attempt ${attempt}).`);
      },
    },
  );
}

/** True for a settled disconnected state, not one still connecting. */
function isTunnelDown(status: WarpStatus): boolean {
  return (
    status.state?.toLowerCase() === 'disconnected' ||
    (status.reason ?? '').toLowerCase().includes('registration missing')
  );
}

async function writeSummary(
  inputs: ClientInputs,
  version: string | undefined,
  connected: boolean,
  virtualNetwork?: VirtualNetwork,
): Promise<void> {
  try {
    await core.summary
      .addHeading('Cloudflare One client', 3)
      .addTable([
        [
          { data: 'Setting', header: true },
          { data: 'Value', header: true },
        ],
        ['Version', version ?? 'unknown'],
        ['Organization', inputs.organization],
        ['Connected', connected ? 'yes' : 'no'],
        [
          'Virtual network',
          virtualNetwork === undefined
            ? 'default'
            : `${virtualNetwork.name} (${virtualNetwork.id})`,
        ],
      ])
      .write();
  } catch (error) {
    core.debug(`Could not write the job summary: ${errorMessage(error)}`);
  }
}
