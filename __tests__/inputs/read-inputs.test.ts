import { describe, expect, it } from 'vitest';

import { InputError, parseAdditionalConfig, readInputs } from '../../src/inputs/read-inputs.js';
import { inputSource } from '../helpers/inputs.js';

const MINIMUM = {
  organization: 'example-team',
  'auth-client-id': 'client-id',
  'auth-client-secret': 'client-secret',
};

describe('readInputs', () => {
  it('builds an mdm config from the minimum viable inputs', () => {
    const inputs = readInputs(inputSource(MINIMUM));

    expect(inputs.organization).toBe('example-team');
    expect(inputs.mdmConfig).toEqual({
      organization: 'example-team',
      auth_client_id: 'client-id',
      auth_client_secret: 'client-secret',
      onboarding: false,
    });
  });

  it('applies the documented behavior defaults', () => {
    const inputs = readInputs(inputSource(MINIMUM));

    expect(inputs.version).toBe('latest');
    expect(inputs.connect).toBe(true);
    expect(inputs.cleanup).toBe(true);
    expect(inputs.virtualNetwork).toBeUndefined();
    expect(inputs.registrationTimeoutMs).toBe(120_000);
    expect(inputs.connectTimeoutMs).toBe(120_000);
  });

  it('masks the service token secret', () => {
    const source = inputSource(MINIMUM);
    readInputs(source);

    expect(source.secrets).toEqual(['client-secret']);
  });

  it('masks secret-looking keys that arrive through additional-mdm-config', () => {
    const source = inputSource({
      ...MINIMUM,
      'additional-mdm-config': '{"vendor_token": "tok_abc"}',
    });
    readInputs(source);

    expect(source.secrets).toContain('tok_abc');
  });

  it('omits parameters that were left empty so Cloudflare defaults apply', () => {
    const inputs = readInputs(inputSource(MINIMUM));

    expect(inputs.mdmConfig).not.toHaveProperty('service_mode');
    expect(inputs.mdmConfig).not.toHaveProperty('proxy_port');
    // No default, so the device profile and Cloudflare's MASQUE + post-quantum apply.
    expect(inputs.mdmConfig).not.toHaveProperty('enable_post_quantum');
    expect(inputs.mdmConfig).not.toHaveProperty('warp_tunnel_protocol');
  });

  it('maps kebab-case inputs onto snake_case mdm keys', () => {
    const inputs = readInputs(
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
      expect(() => readInputs(inputSource({ ...MINIMUM, [name]: '' }))).toThrow(
        new InputError(`Input "${name}" is required.`),
      );
    },
  );

  it('requires an organization', () => {
    expect(() => readInputs(inputSource({}))).toThrow(
      new InputError('Input "organization" is required.'),
    );
  });

  it('rejects a value outside an enumeration', () => {
    expect(() => readInputs(inputSource({ ...MINIMUM, 'service-mode': 'turbo' }))).toThrow(
      /must be one of warp, 1dot1, proxy, postureonly, tunnelonly/,
    );
  });

  it('rejects an out-of-range integer', () => {
    expect(() => readInputs(inputSource({ ...MINIMUM, 'proxy-port': '70000' }))).toThrow(
      /must be at most 65535/,
    );
    expect(() => readInputs(inputSource({ ...MINIMUM, 'proxy-port': '-1' }))).toThrow(
      /must be at least 0/,
    );
  });

  it('rejects a non-numeric integer', () => {
    expect(() => readInputs(inputSource({ ...MINIMUM, 'proxy-port': 'many' }))).toThrow(
      /must be a whole number/,
    );
  });

  it('rejects a non-boolean boolean', () => {
    expect(() => readInputs(inputSource({ ...MINIMUM, 'enable-pmtud': 'maybe' }))).toThrow(
      /must be true or false/,
    );
  });

  it.each(['true', 'TRUE', 'yes', '1'])('accepts %s as true', (raw) => {
    expect(readInputs(inputSource({ ...MINIMUM, 'enable-pmtud': raw })).mdmConfig).toMatchObject({
      enable_pmtud: true,
    });
  });

  it.each(['false', 'False', 'no', '0'])('accepts %s as false', (raw) => {
    expect(readInputs(inputSource({ ...MINIMUM, 'enable-pmtud': raw })).mdmConfig).toMatchObject({
      enable_pmtud: false,
    });
  });

  it.each([
    ['an ID', '11111111-1111-4111-a111-111111111111'],
    ['a name', 'staging-vpc'],
  ])('passes %s through for the client to resolve', (_label, value) => {
    expect(readInputs(inputSource({ ...MINIMUM, 'virtual-network': value })).virtualNetwork).toBe(
      value,
    );
  });

  it('converts timeout inputs from seconds to milliseconds', () => {
    const inputs = readInputs(
      inputSource({ ...MINIMUM, 'connect-timeout': '30', 'registration-timeout': '45' }),
    );

    expect(inputs.connectTimeoutMs).toBe(30_000);
    expect(inputs.registrationTimeoutMs).toBe(45_000);
  });

  it('rejects a non-positive timeout', () => {
    expect(() => readInputs(inputSource({ ...MINIMUM, 'connect-timeout': '0' }))).toThrow(
      /must be at least 1/,
    );
  });

  it('lets additional-mdm-config reach a modeled parameter the caller left alone', () => {
    // Enum validation encodes what Cloudflare documents today, so the escape
    // hatch has to reach past it.
    const inputs = readInputs(
      inputSource({
        ...MINIMUM,
        'additional-mdm-config': '{"service_mode": "some_future_mode"}',
      }),
    );

    expect(inputs.mdmConfig).toMatchObject({ service_mode: 'some_future_mode' });
  });

  it('overrides a default the caller never set', () => {
    const inputs = readInputs(
      inputSource({ ...MINIMUM, 'additional-mdm-config': '{"onboarding": true}' }),
    );

    expect(inputs.mdmConfig).toMatchObject({ onboarding: true });
  });

  it('refuses to contradict an input the caller did set', () => {
    expect(() =>
      readInputs(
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
    expect(() => readInputs(inputSource({ ...MINIMUM, 'service-mode': 'prox' }))).toThrow(
      /must be one of warp, 1dot1, proxy, postureonly, tunnelonly/,
    );
  });

  it('merges additional-mdm-config after the modeled parameters', () => {
    const inputs = readInputs(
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
    readInputs(source);

    expect(source.warnings).toHaveLength(warnings);
  });
});

describe('additional-mdm-config typing', () => {
  it.each([
    ['{"enable_post_quantum": "true"}', /"enable_post_quantum" must be a boolean/],
    ['{"proxy_port": "40000"}', /"proxy_port" must be an integer/],
  ])('rejects %s, whose type would reach mdm.xml wrong', (json, message) => {
    expect(() => readInputs(inputSource({ ...MINIMUM, 'additional-mdm-config': json }))).toThrow(
      message,
    );
  });

  it('does not apply enum validation, so new upstream values stay usable', () => {
    const { mdmConfig } = readInputs(
      inputSource({ ...MINIMUM, 'additional-mdm-config': '{"service_mode": "some_future_mode"}' }),
    );

    expect(mdmConfig).toMatchObject({ service_mode: 'some_future_mode' });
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
