import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

import { ACTION_INPUTS, ACTION_OUTPUTS } from '../src/inputs/action-io.js';
import { MDM_PARAMETERS } from '../src/inputs/mdm-parameters.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

interface ActionYml {
  readonly inputs: Record<string, { description: string; required?: boolean; default?: string }>;
  readonly outputs: Record<string, { description: string }>;
  readonly runs: { using: string; main: string; post: string; 'post-if': string };
}

const actionYml = load(readFileSync(join(ROOT, 'action.yml'), 'utf8')) as ActionYml;

const allInputNames = [
  ...MDM_PARAMETERS.map((parameter) => parameter.input),
  ...ACTION_INPUTS.map((input) => input.name),
];

describe('parameter schema', () => {
  it('names every input in kebab-case', () => {
    expect(allInputNames.filter((name) => !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name))).toEqual([]);
  });

  it('has no duplicate input names', () => {
    expect(allInputNames.length).toBe(new Set(allInputNames).size);
  });

  it('has no duplicate mdm keys', () => {
    const keys = MDM_PARAMETERS.map((parameter) => parameter.key);
    expect(keys.length).toBe(new Set(keys).size);
  });

  it('ends every description with a full stop so action.yml reads consistently', () => {
    for (const description of [
      ...MDM_PARAMETERS.map((parameter) => parameter.description),
      ...ACTION_INPUTS.map((input) => input.description),
      ...ACTION_OUTPUTS.map((output) => output.description),
    ]) {
      expect(description).toMatch(/\.$/);
    }
  });

  it('only constrains ranges on integer parameters', () => {
    for (const parameter of MDM_PARAMETERS) {
      if (parameter.type !== 'integer') {
        expect(parameter.min).toBeUndefined();
        expect(parameter.max).toBeUndefined();
      }
    }
  });

  it('only enumerates values for string parameters', () => {
    for (const parameter of MDM_PARAMETERS) {
      if (parameter.allowed !== undefined) {
        expect(parameter.type).toBe('string');
        expect(parameter.allowed.length).toBeGreaterThan(1);
      }
    }
  });

  it('keeps every default within its own constraints', () => {
    for (const parameter of MDM_PARAMETERS) {
      if (parameter.default === undefined) {
        continue;
      }

      if (parameter.allowed !== undefined) {
        expect(parameter.allowed).toContain(parameter.default);
      }

      if (parameter.type === 'boolean') {
        expect(['true', 'false']).toContain(parameter.default);
      }

      if (parameter.type === 'integer') {
        expect(parameter.default).toMatch(/^-?\d+$/);
      }
    }
  });

  it('marks the service token secret as secret and nothing else', () => {
    expect(
      MDM_PARAMETERS.filter((parameter) => parameter.secret === true).map((p) => p.key),
    ).toEqual(['auth_client_secret']);
  });
});

describe('action.yml', () => {
  it('is the schema, as the runner will parse it', () => {
    const entry = (definition: { description: string; required?: boolean; default?: string }) => ({
      description: definition.description,
      ...(definition.required === true && { required: true }),
      ...(definition.default !== undefined && { default: definition.default }),
    });

    expect(actionYml.inputs).toEqual(
      Object.fromEntries([
        // MDM defaults live in code only; see scripts/generate-docs.ts.
        ...MDM_PARAMETERS.map(({ input, description, required }) => [
          input,
          entry({ description, ...(required === true && { required }) }),
        ]),
        ...ACTION_INPUTS.map((input) => [input.name, entry(input)]),
      ]),
    );

    expect(actionYml.outputs).toEqual(
      Object.fromEntries(
        ACTION_OUTPUTS.map((output) => [output.name, { description: output.description }]),
      ),
    );
  });

  it('runs on the Node runtime the runner still supports, with a post step', () => {
    expect(actionYml.runs).toEqual({
      using: 'node24',
      main: 'dist/main/index.js',
      post: 'dist/post/index.js',
      'post-if': 'always()',
    });
  });
});
