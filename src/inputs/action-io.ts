/**
 * Inputs that control what the action does, as opposed to what it writes into
 * `mdm.xml`, and the outputs it sets. Generated into `action.yml` and the
 * README alongside {@link MDM_PARAMETERS}.
 */

export interface ActionInputDefinition {
  readonly name: string;
  readonly description: string;
  readonly default?: string;
}

export const ACTION_INPUTS: readonly ActionInputDefinition[] = [
  {
    name: 'mode',
    default: 'all',
    description:
      'What to do. all installs, configures and connects the client. install only installs it, for example into a custom runner image, and needs no credentials. connect configures and connects a client that is already installed. disconnect takes the tunnel down before the job ends, and needs no credentials.',
  },
  {
    name: 'version',
    default: 'latest',
    description:
      'Client version to install, for example 2026.6.822.0. Use latest to track the Cloudflare package repository. Ignored when mode is connect or disconnect.',
  },
  {
    name: 'connect',
    default: 'true',
    description:
      'Connect the tunnel after registering. Set to false to install and configure only.',
  },
  {
    name: 'virtual-network',
    description:
      'Virtual network to route through once connected, given as either its name or its ID.',
  },
  {
    name: 'registration-timeout',
    default: '120',
    description: 'Seconds to wait for the client to register with your Cloudflare organization.',
  },
  {
    name: 'connect-timeout',
    default: '120',
    description: 'Seconds to wait for the tunnel to reach the connected state.',
  },
  {
    name: 'cleanup',
    default: 'true',
    description:
      'Disconnect, delete the device registration and remove mdm.xml when the job finishes.',
  },
  {
    name: 'additional-mdm-config',
    description:
      'JSON object of extra MDM parameters to merge into mdm.xml, for parameters this action does not model yet.',
  },
] as const;

export interface ActionOutputDefinition {
  readonly name: string;
  readonly description: string;
}

export const ACTION_OUTPUTS: readonly ActionOutputDefinition[] = [
  { name: 'version', description: 'Version of the Cloudflare One client that was installed.' },
  {
    name: 'connected',
    description: 'Whether the tunnel reached the connected state: true or false.',
  },
  {
    name: 'virtual-network-id',
    description:
      'ID of the virtual network the tunnel was switched to, empty if none was requested.',
  },
  {
    name: 'tunnel-protocol',
    description:
      "Tunnel protocol in the client's settings once connected, for example MASQUE. Empty if not reported.",
  },
  {
    name: 'post-quantum',
    description:
      'Post-quantum setting in the client\'s settings once connected, for example "Enabled (downgrades allowed)". Empty if not reported.',
  },
  {
    name: 'mdm-config-path',
    description: 'Path of the generated mdm.xml file on the runner.',
  },
] as const;
