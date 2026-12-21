import * as plist from 'plist';
import { describe, expect, it } from 'vitest';

import { escapeXmlText, renderPlistDict, type PlistDict } from '../../src/lib/plist.js';

/**
 * Reads our output back with the `plist` package.
 *
 * Wrapping in a minimal envelope is only necessary because the library parses
 * documents while the Cloudflare Linux format is a bare `<dict>`; the dict
 * itself is byte-for-byte what we generated.
 */
function roundTrip(dictionary: PlistDict): unknown {
  const document = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
${renderPlistDict(dictionary)}</plist>`;

  return plist.parse(document);
}

/** Built at runtime so this file contains no literal control characters. */
const NUL = String.fromCharCode(0);
const VERTICAL_TAB = String.fromCharCode(11);
const TAB = String.fromCharCode(9);

describe('escapeXmlText', () => {
  it('escapes only the characters that are illegal as character data', () => {
    expect(escapeXmlText('a & b < c > d')).toBe('a &amp; b &lt; c &gt; d');
  });

  it('leaves quotes alone because they are legal in a text node', () => {
    expect(escapeXmlText(`it's "fine"`)).toBe(`it's "fine"`);
  });
});

describe('renderPlistDict', () => {
  it('renders each supported value type with its plist element', () => {
    expect(
      renderPlistDict({
        organization: 'example',
        onboarding: false,
        switch_locked: true,
        auto_connect: 15,
      }),
    ).toBe(
      [
        '<dict>',
        '  <key>organization</key>',
        '  <string>example</string>',
        '  <key>onboarding</key>',
        '  <false/>',
        '  <key>switch_locked</key>',
        '  <true/>',
        '  <key>auto_connect</key>',
        '  <integer>15</integer>',
        '</dict>',
        '',
      ].join('\n'),
    );
  });

  it('preserves insertion order so output is byte-stable', () => {
    const first = renderPlistDict({ b: '2', a: '1' });
    const second = renderPlistDict({ b: '2', a: '1' });

    expect(first).toBe(second);
    expect(first.indexOf('<key>b</key>')).toBeLessThan(first.indexOf('<key>a</key>'));
  });

  it('renders an empty dictionary', () => {
    expect(renderPlistDict({})).toBe('<dict>\n</dict>\n');
  });

  it('escapes values that would otherwise break the document', () => {
    expect(renderPlistDict({ support_url: 'https://example.com/?a=1&b=2' })).toContain(
      '<string>https://example.com/?a=1&amp;b=2</string>',
    );
  });

  it('rejects control characters that XML cannot represent', () => {
    expect(() => renderPlistDict({ organization: `bad${NUL}value` })).toThrow(/not valid in XML/);
    expect(() => renderPlistDict({ organization: `bad${VERTICAL_TAB}value` })).toThrow(
      /not valid in XML/,
    );
  });

  it('accepts tabs, newlines and astral characters', () => {
    expect(() => renderPlistDict({ note: `a${TAB}b\nc\u{1F600}` })).not.toThrow();
  });

  it('rejects non-integer numbers', () => {
    expect(() => renderPlistDict({ auto_connect: 1.5 })).toThrow(/safe integer/);
  });

  it('rejects keys that are not valid XML element content', () => {
    expect(() => renderPlistDict({ 'not a key': 'x' })).toThrow(/MDM keys must start with/);
    expect(() => renderPlistDict({ '1leading-digit': 'x' })).toThrow(/MDM keys must start with/);
  });
});

describe('round-tripping through the plist package', () => {
  // An independent implementation of the same format reading back exactly
  // what went in checks element choice, escaping and structure at once.
  it.each<[string, PlistDict]>([
    ['the minimum viable config', { organization: 'example-team' }],
    [
      'every scalar type',
      { organization: 'team', onboarding: false, enable_pmtud: true, proxy_port: 40_000 },
    ],
    ['zero and negative integers', { a: 0, b: -1 }],
    ['an empty string', { comment: '' }],
    ['XML metacharacters', { support_url: 'https://example.com/?a=1&b=2<3>4' }],
    ['quotes and apostrophes', { name: `it's "quoted"` }],
    ['non-ASCII text', { name: 'München — 東京 🎉' }],
    ['a secret-shaped value', { auth_client_secret: 'aBc123+/=.-_~' }],
    ['newlines and tabs', { note: `line1\nline2${String.fromCharCode(9)}tabbed` }],
  ])('preserves %s', (_label, dictionary) => {
    expect(roundTrip(dictionary)).toEqual(dictionary);
  });

  it('produces a document the library considers well formed', () => {
    expect(() => roundTrip({ organization: 'team', onboarding: false })).not.toThrow();
  });
});
