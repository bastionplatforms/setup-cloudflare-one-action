import * as core from '@actions/core';

import type { CommandRunner } from '../lib/exec.js';
import { isSecretMdmKey } from '../inputs/mdm-parameters.js';
import { renderPlistDict, type PlistDict } from '../lib/plist.js';
import { removeRootFile, writeRootFile } from '../lib/system.js';

/**
 * Where the Linux client looks for its managed configuration.
 *
 * @see https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/deployment/mdm-deployment/
 */
export const MDM_DIRECTORY = '/var/lib/cloudflare-warp';
export const MDM_CONFIG_PATH = `${MDM_DIRECTORY}/mdm.xml`;

/** Summary of the configuration with secret values replaced, safe to log. */
export function describeMdmConfig(config: PlistDict): string {
  return Object.entries(config)
    .map(([key, value]) => `  ${key} = ${isSecretMdmKey(key) ? '***' : String(value)}`)
    .join('\n');
}

/** Writes `mdm.xml` root-owned and mode 0600; it holds the service token. */
export async function writeMdmConfig(runner: CommandRunner, config: PlistDict): Promise<string> {
  core.debug(`Managed configuration:\n${describeMdmConfig(config)}`);

  await writeRootFile(runner, {
    destination: MDM_CONFIG_PATH,
    mode: '0600',
    content: renderPlistDict(config),
  });

  core.info(`Wrote managed configuration to ${MDM_CONFIG_PATH}.`);

  return MDM_CONFIG_PATH;
}

/** Removes `mdm.xml`, so the service token does not outlive the job. */
export async function removeMdmConfig(runner: CommandRunner): Promise<void> {
  await removeRootFile(runner, MDM_CONFIG_PATH);
}
