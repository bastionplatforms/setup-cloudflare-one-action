/**
 * Serializer for the property list dialect the Cloudflare One client reads
 * from `mdm.xml`. On Linux that is a bare `<dict>` element: no XML
 * declaration, no DOCTYPE, no `<plist>` wrapper.
 *
 * @see https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/deployment/mdm-deployment/
 */

export type PlistValue = string | boolean | number;

export type PlistDict = Readonly<Record<string, PlistValue>>;

/** Characters outside this set cannot be represented in an XML 1.0 document. */
const INVALID_XML_CHARACTERS =
  // Tab, newline and carriage return are the only control characters XML allows.
  // eslint-disable-next-line no-control-regex
  /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;

/** MDM keys are snake_case identifiers. */
const VALID_KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

/** Escapes the three characters that are not legal as XML character data. */
export function escapeXmlText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function renderValue(key: string, value: PlistValue): string {
  if (typeof value === 'boolean') {
    return value ? '<true/>' : '<false/>';
  }

  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new Error(
        `Cannot serialize "${key}": expected a safe integer but received ${String(value)}.`,
      );
    }
    return `<integer>${value}</integer>`;
  }

  if (INVALID_XML_CHARACTERS.test(value)) {
    throw new Error(
      `Cannot serialize "${key}": the value contains a character that is not valid in XML.`,
    );
  }

  return `<string>${escapeXmlText(value)}</string>`;
}

/** Renders a `<dict>`. Key order is preserved, so output is byte-stable. */
export function renderPlistDict(dictionary: PlistDict): string {
  const lines = ['<dict>'];

  for (const [key, value] of Object.entries(dictionary)) {
    if (!VALID_KEY.test(key)) {
      throw new Error(
        `Cannot serialize "${key}": MDM keys must start with a letter or underscore and contain only letters, digits, underscores, dots or hyphens.`,
      );
    }

    lines.push(`  <key>${escapeXmlText(key)}</key>`, `  ${renderValue(key, value)}`);
  }

  lines.push('</dict>', '');

  return lines.join('\n');
}
