import { describe, expect, it } from 'vitest';

import {
  InputError,
  parseAdditionalConfig,
  readInputs,
  type ClientInputs,
  type InputSource,
} from '../../src/inputs/read-inputs.js';
import { inputSource } from '../helpers/inputs.js';

const MINIMUM = {
  organization: 'example-team',
  'auth-client-id': 'client-id',
  'auth-client-secret': 'client-secret',
};

/** Reads inputs in a mode that registers, so every client field is present. */
function readClient(source: InputSource): ClientInputs {
  const inputs = readInputs(source);
  if (inputs.mode === 'install' || inputs.mode === 'disconnect') {
    throw new Error('Expected a mode that registers.');
  }
  return inputs;
}

describe('readInputs', () => {
  it('builds an mdm config from the minimum viable inputs', () => {
    const inputs = readClient(inputSource(MINIMUM));

    expect(inputs.organization).toBe('example-team');
    expect(inputs.mdmConfig).toEqual({
      organization: 'example-team',
      auth_client_id: 'client-id',
      auth_client_secret: 'client-secret',
      onboarding: false,
    });
  });

  it('applies the documented behavior defaults', () => {
    const inputs = readClient(inputSource(MINIMUM));

    expect(inputs.version).toBe('latest');
    expect(inputs.connect).toBe(true);
    expect(inputs.cleanup).toBe(true);
    expect(inputs.virtualNetwork).toBeUndefined();
    expect(inputs.registrationTimeoutMs).toBe(120_000);
    expect(inputs.connectTimeoutMs).toBe(120_000);
  });

  it('masks the service token secret', () => {
    const source = inputSource(MINIMUM);
    readClient(source);

    expect(source.secrets).toEqual(['client-secret']);
  });

  it('masks secret-looking keys that arrive through additional-mdm-config', () => {
    const source = inputSource({
      ...MINIMUM,
      'additional-mdm-config': '{"vendor_token": "tok_abc"}',
    });
    readClient(source);

    expect(source.secrets).toContain('tok_abc');
  });

  it('omits parameters that were left empty so Cloudflare defaults apply', () => {
    const inputs = readClient(inputSource(MINIMUM));

    expect(inputs.mdmConfig).not.toHaveProperty('service_mode');
    expect(inputs.mdmConfig).not.toHaveProperty('proxy_port');
    // No default, so the device profile and Cloudflare's MASQUE + post-quantum apply.
    expect(inputs.mdmConfig).not.toHaveProperty('enable_post_quantum');
    expect(inputs.mdmConfig).not.toHaveProperty('warp_tunnel_protocol');
  });

  it('maps kebab-case inputs onto snake_case mdm keys', () => {
    const inputs = readClient(
      inputSource({
        ...MINIMUM,
        'service-mode': 'proxy',
        'proxy-port': '40000',
        'warp-tunnel-protocol': 'wireguard',
        'enable-post-quantum': 'false',
        'gateway-unique-id': 'abc123',
      }),
    );

    expect(inputs.mdmConfig).toMatchObject({
      service_mode: 'proxy',
      proxy_port: 40_000,
      warp_tunnel_protocol: 'wireguard',
      enable_post_quantum: false,
      gateway_unique_id: 'abc123',
    });
  });

  it.each(['auth-client-id', 'auth-client-secret'])(
    'requires %s, since headless enrollment needs the service token',
    (name) => {
      expect(() => readClient(inputSource({ ...MINIMUM, [name]: '' }))).toThrow(
        new InputError(`Input "${name}" is required.`),
      );
    },
  );

  it('requires an organization', () => {
    expect(() => readClient(inputSource({}))).toThrow(
      new InputError('Input "organization" is required.'),
    );
  });

  it('rejects a value outside an enumeration', () => {
    expect(() => readClient(inputSource({ ...MINIMUM, 'service-mode': 'turbo' }))).toThrow(
      /must be one of warp, 1dot1, proxy, postureonly, tunnelonly/,
    );
  });

  it('rejects an out-of-range integer', () => {
    expect(() => readClient(inputSource({ ...MINIMUM, 'proxy-port': '70000' }))).toThrow(
      /must be at most 65535/,
    );
    expect(() => readClient(inputSource({ ...MINIMUM, 'proxy-port': '-1' }))).toThrow(
      /must be at least 0/,
    );
  });

  it('rejects a non-numeric integer', () => {
    expect(() => readClient(inputSource({ ...MINIMUM, 'proxy-port': 'many' }))).toThrow(
      /must be a whole number/,
    );
  });

  it('rejects a non-boolean boolean', () => {
    expect(() => readClient(inputSource({ ...MINIMUM, 'enable-pmtud': 'maybe' }))).toThrow(
      /must be true or false/,
    );
  });

  it.each(['true', 'TRUE', 'yes', '1'])('accepts %s as true', (raw) => {
    expect(readClient(inputSource({ ...MINIMUM, 'enable-pmtud': raw })).mdmConfig).toMatchObject({
      enable_pmtud: true,
    });
  });

  it.each(['false', 'False', 'no', '0'])('accepts %s as false', (raw) => {
    expect(readClient(inputSource({ ...MINIMUM, 'enable-pmtud': raw })).mdmConfig).toMatchObject({
      enable_pmtud: false,
    });
  });

  it.each([
    ['an ID', '11111111-1111-4111-a111-111111111111'],
    ['a name', 'staging-vpc'],
  ])('passes %s through for the client to resolve', (_label, value) => {
    expect(readClient(inputSource({ ...MINIMUM, 'virtual-network': value })).virtualNetwork).toBe(
      value,
    );
  });

  it('converts timeout inputs from seconds to milliseconds', () => {
    const inputs = readClient(
      inputSource({ ...MINIMUM, 'connect-timeout': '30', 'registration-timeout': '45' }),
    );

    expect(inputs.connectTimeoutMs).toBe(30_000);
    expect(inputs.registrationTimeoutMs).toBe(45_000);
  });

  it('rejects a non-positive timeout', () => {
    expect(() => readClient(inputSource({ ...MINIMUM, 'connect-timeout': '0' }))).toThrow(
      /must be at least 1/,
    );
  });

  it('lets additional-mdm-config reach a modeled parameter the caller left alone', () => {
    // Enum validation encodes what Cloudflare documents today, so the escape
    // hatch has to reach past it.
    const inputs = readClient(
      inputSource({
        ...MINIMUM,
        'additional-mdm-config': '{"service_mode": "some_future_mode"}',
      }),
    );

    expect(inputs.mdmConfig).toMatchObject({ service_mode: 'some_future_mode' });
  });

  it('overrides a default the caller never set', () => {
    const inputs = readClient(
      inputSource({ ...MINIMUM, 'additional-mdm-config': '{"onboarding": true}' }),
    );

    expect(inputs.mdmConfig).toMatchObject({ onboarding: true });
  });

  it('refuses to contradict an input the caller did set', () => {
    expect(() =>
      readClient(
        inputSource({
          ...MINIMUM,
          'service-mode': 'proxy',
          'additional-mdm-config': '{"service_mode": "warp"}',
        }),
      ),
    ).toThrow(
      /sets "service_mode", which is also set by the "service-mode" input\. Remove one of them\./,
    );
  });

  it('still rejects an unknown value on the dedicated input, catching typos', () => {
    expect(() => readClient(inputSource({ ...MINIMUM, 'service-mode': 'prox' }))).toThrow(
      /must be one of warp, 1dot1, proxy, postureonly, tunnelonly/,
    );
  });

  it('merges additional-mdm-config after the modeled parameters', () => {
    const inputs = readClient(
      inputSource({
        ...MINIMUM,
        'additional-mdm-config':
          '{"switch_locked": true, "support_url": "mailto:ops@example.com", "auto_connect": 3}',
      }),
    );

    // Parameters this action deliberately does not model stay reachable.
    expect(inputs.mdmConfig).toMatchObject({
      switch_locked: true,
      support_url: 'mailto:ops@example.com',
      auto_connect: 3,
    });
  });
});

describe('post-quantum and MASQUE', () => {
  it.each([
    [{ 'enable-post-quantum': 'true', 'warp-tunnel-protocol': 'wireguard' }, 1],
    [
      {
        'additional-mdm-config':
          '{"enable_post_quantum": true, "warp_tunnel_protocol": "wireguard"}',
      },
      1,
    ],
    [{ 'enable-post-quantum': 'true', 'warp-tunnel-protocol': 'masque' }, 0],
    [{ 'warp-tunnel-protocol': 'wireguard' }, 0],
  ])('warns for %j only when post-quantum is paired with WireGuard', (values, warnings) => {
    const source = inputSource({ ...MINIMUM, ...values });
    readClient(source);

    expect(source.warnings).toHaveLength(warnings);
  });
});

describe('additional-mdm-config typing', () => {
  it.each([
    ['{"enable_post_quantum": "true"}', /"enable_post_quantum" must be a boolean/],
    ['{"proxy_port": "40000"}', /"proxy_port" must be an integer/],
  ])('rejects %s, whose type would reach mdm.xml wrong', (json, message) => {
    expect(() => readClient(inputSource({ ...MINIMUM, 'additional-mdm-config': json }))).toThrow(
      message,
    );
  });

  it('does not apply enum validation, so new upstream values stay usable', () => {
    const { mdmConfig } = readClient(
      inputSource({ ...MINIMUM, 'additional-mdm-config': '{"service_mode": "some_future_mode"}' }),
    );

    expect(mdmConfig).toMatchObject({ service_mode: 'some_future_mode' });
  });
});

describe('readInputs mode', () => {
  it('defaults to all', () => {
    expect(readInputs(inputSource(MINIMUM)).mode).toBe('all');
  });

  it('needs nothing but the version to install', () => {
    expect(readInputs(inputSource({ mode: 'install', version: '2026.6.822.0' }))).toEqual({
      mode: 'install',
      version: '2026.6.822.0',
    });
    expect(readInputs(inputSource({ mode: 'install' }))).toEqual({
      mode: 'install',
      version: 'latest',
    });
  });

  it('warns about inputs that mode install ignores, without reading them', () => {
    const source = inputSource({
      ...MINIMUM,
      mode: 'install',
      'proxy-port': 'not-a-port',
      // Filled in from action.yml by the runner, so not the caller's doing.
      connect: 'true',
      cleanup: 'true',
    });

    readInputs(source);

    expect(source.warnings).toEqual([
      'Ignoring "organization", "auth-client-id", "auth-client-secret", "proxy-port" because mode is install.',
    ]);
    expect(source.secrets).toEqual([]);
  });

  it('still requires the credentials for mode connect, and warns that it ignores the version', () => {
    expect(() => readInputs(inputSource({ mode: 'connect' }))).toThrow(
      new InputError('Input "organization" is required.'),
    );

    const defaulted = inputSource({ ...MINIMUM, mode: 'connect', version: 'latest' });
    expect(readInputs(defaulted).mode).toBe('connect');
    expect(defaulted.warnings).toEqual([]);

    const pinned = inputSource({ ...MINIMUM, mode: 'connect', version: '2026.6.822.0' });
    readInputs(pinned);
    expect(pinned.warnings).toEqual(['Ignoring "version" because mode is connect.']);
  });

  it('needs nothing to disconnect, and warns about what it ignores', () => {
    const bare = inputSource({ mode: 'disconnect', version: 'latest', cleanup: 'true' });
    expect(readInputs(bare)).toEqual({ mode: 'disconnect' });
    expect(bare.warnings).toEqual([]);

    const extra = inputSource({ ...MINIMUM, mode: 'disconnect', version: '2026.6.822.0' });
    expect(readInputs(extra)).toEqual({ mode: 'disconnect' });
    expect(extra.warnings).toEqual([
      'Ignoring "organization", "auth-client-id", "auth-client-secret", "version" because mode is disconnect.',
    ]);
  });

  it('rejects an unknown mode', () => {
    expect(() => readInputs(inputSource({ ...MINIMUM, mode: 'deploy' }))).toThrow(
      new InputError(
        'Input "mode" must be one of all, install, connect, disconnect, but was "deploy".',
      ),
    );
  });
});

describe('parseAdditionalConfig', () => {
  it('treats an empty value as no extra configuration', () => {
    expect(parseAdditionalConfig('   ')).toEqual({});
  });

  it('rejects malformed JSON without echoing the input, which may hold a secret', () => {
    expect(() => parseAdditionalConfig('{"auth_client_secret": hunter2}')).toThrow(
      new InputError('Input "additional-mdm-config" must be valid JSON.'),
    );
  });

  it.each(['[]', '"text"', '42', 'null'])('rejects %s because it is not an object', (raw) => {
    expect(() => parseAdditionalConfig(raw)).toThrow(/must be a JSON object/);
  });

  it('rejects value types the plist format cannot represent', () => {
    expect(() => parseAdditionalConfig('{"nested": {"a": 1}}')).toThrow(
      /must be a string, boolean or whole number/,
    );
    expect(() => parseAdditionalConfig('{"fractional": 1.5}')).toThrow(
      /must be a string, boolean or whole number/,
    );
  });
});

describe('coreInputSource', () => {
  it('reads the INPUT_* environment variables the runner sets', async () => {
    const { coreInputSource } = await import('../../src/inputs/read-inputs.js');

    process.env['INPUT_ORGANIZATION'] = 'from-env';
    try {
      expect(coreInputSource.get('organization')).toBe('from-env');
      expect(coreInputSource.get('missing')).toBe('');
      expect(() => {
        coreInputSource.setSecret('shhh');
      }).not.toThrow();
    } finally {
      delete process.env['INPUT_ORGANIZATION'];
    }
  });
});
