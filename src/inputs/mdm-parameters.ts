/**
 * The Cloudflare One MDM parameters this action exposes as workflow inputs:
 * those documented for Linux that can change a CI job's outcome. Everything
 * else is reachable through `additional-mdm-config`.
 *
 * This table is the single source of truth. `action.yml`, the input parser,
 * the `mdm.xml` writer and the README table are derived from or checked
 * against it, so run `pnpm docs:generate` after editing it.
 *
 * @see https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/deployment/mdm-deployment/parameters/
 */

export const MDM_PARAMETERS_DOC_URL =
  'https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/deployment/mdm-deployment/parameters/';

/** Value kinds representable in the Apple property list dialect `mdm.xml` uses. */
export type MdmValueType = 'string' | 'boolean' | 'integer';

export interface MdmParameter {
  /** Workflow input name, kebab-case per GitHub Actions convention. */
  readonly input: string;
  /** Cloudflare MDM key as written into `mdm.xml`. */
  readonly key: string;
  readonly type: MdmValueType;
  /** Single-sentence description, mirrored verbatim into `action.yml`. */
  readonly description: string;
  /** Required to register, so in every mode but `install`. */
  readonly required?: boolean;
  /**
   * Value used when the input is omitted. Absent means the key is left out of
   * `mdm.xml` entirely so the Cloudflare-side default applies.
   */
  readonly default?: string;
  /** Permitted values for enumerated string parameters. */
  readonly allowed?: readonly string[];
  /** Inclusive lower bound for integer parameters. */
  readonly min?: number;
  /** Inclusive upper bound for integer parameters. */
  readonly max?: number;
  /** Registered with the runner's log masker before use. */
  readonly secret?: boolean;
  /** Extra guidance surfaced in the README but too long for `action.yml`. */
  readonly notes?: string;
}

export const MDM_PARAMETERS: readonly MdmParameter[] = [
  {
    input: 'organization',
    key: 'organization',
    type: 'string',
    required: true,
    description:
      'Cloudflare Zero Trust team name to register the device with, without the .cloudflareaccess.com suffix.',
  },
  {
    input: 'auth-client-id',
    key: 'auth_client_id',
    type: 'string',
    required: true,
    description:
      'Client ID of the Access service token used to enroll the device without a browser.',
    notes: 'Allow the token in a device enrollment rule whose action is `Service Auth`.',
  },
  {
    input: 'auth-client-secret',
    key: 'auth_client_secret',
    type: 'string',
    required: true,
    secret: true,
    description: 'Client secret of the Access service token used to enroll the device.',
    notes: 'Always pass this from a secret. The action masks it in logs.',
  },
  {
    input: 'enable-pmtud',
    key: 'enable_pmtud',
    type: 'boolean',
    description: 'Enable Path MTU Discovery on the tunnel.',
  },
  {
    input: 'enable-post-quantum',
    key: 'enable_post_quantum',
    type: 'boolean',
    description:
      'Enable post-quantum key agreement on the tunnel. Requires the MASQUE tunnel protocol.',
    notes:
      'Cloudflare enables it by default on MASQUE devices. Needs client 2025.5.735.1 or later on Linux.',
  },
  {
    input: 'environment',
    key: 'environment',
    type: 'string',
    allowed: ['normal', 'fedramp_high'],
    description: 'Cloudflare environment the client connects to.',
  },
  {
    input: 'gateway-unique-id',
    key: 'gateway_unique_id',
    type: 'string',
    description: 'DoH subdomain of the Gateway DNS location that should receive all DNS queries.',
  },
  {
    input: 'onboarding',
    key: 'onboarding',
    type: 'boolean',
    default: 'false',
    description: 'Show the privacy policy onboarding screens. Defaults to false.',
    notes: "Cloudflare's default is `true`; nobody at a runner can dismiss them.",
  },
  {
    input: 'proxy-port',
    key: 'proxy_port',
    type: 'integer',
    min: 0,
    max: 65535,
    description: 'Port the local SOCKS proxy listens on when service-mode is proxy.',
  },
  {
    input: 'service-mode',
    key: 'service_mode',
    type: 'string',
    allowed: ['warp', '1dot1', 'proxy', 'postureonly', 'tunnelonly'],
    description: 'Client operating mode.',
    notes:
      'On a hosted runner `warp` routes runner traffic through Cloudflare; make sure your Split Tunnel policy still allows the runner to reach GitHub. Use `proxy` to leave the runner routing untouched.',
  },
  {
    input: 'warp-tunnel-protocol',
    key: 'warp_tunnel_protocol',
    type: 'string',
    allowed: ['masque', 'wireguard'],
    description: 'Tunnel protocol used for WARP traffic.',
    notes:
      'Cloudflare defaults to `masque` (HTTP/3 over UDP 443, falling back to HTTP/2 over TCP 443). Needs client 2024.11.309.0 or later on Linux.',
  },
] as const;

const SECRET_KEYS: ReadonlySet<string> = new Set(
  MDM_PARAMETERS.filter((parameter) => parameter.secret === true).map((parameter) => parameter.key),
);

/**
 * True for MDM keys whose values must never be logged. Keys arriving through
 * `additional-mdm-config` are not modeled, so their name is the only signal.
 */
export function isSecretMdmKey(key: string): boolean {
  return SECRET_KEYS.has(key) || /secret|token|password|credential/i.test(key);
}
