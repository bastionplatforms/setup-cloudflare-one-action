import commonjs from '@rollup/plugin-commonjs';
import json from '@rollup/plugin-json';
import { nodeResolve } from '@rollup/plugin-node-resolve';
import typescript from '@rollup/plugin-typescript';
import license from 'rollup-plugin-license';

/**
 * Each entry point is bundled standalone so that `dist/<entry>/index.js` has no
 * sibling chunk dependencies. Shared chunks would churn on every build and make
 * the committed `dist/` diff unreadable.
 *
 * @param {string} entry
 * @returns {import('rollup').RollupOptions}
 */
const bundle = (entry) => ({
  input: `src/${entry}.ts`,
  output: {
    file: `dist/${entry}/index.js`,
    format: 'es',
    sourcemap: false,
    inlineDynamicImports: true,
    generatedCode: 'es2015',
  },
  // `@actions/*` ships transpiled CommonJS whose `__awaiter` helpers reference
  // a top-level `this`, and semver has internal cycles. Neither matters once
  // bundled, and neither is actionable here.
  onwarn(warning, warn) {
    const benign = ['THIS_IS_UNDEFINED', 'CIRCULAR_DEPENDENCY'];
    const ids = warning.ids ?? (warning.id === undefined ? [] : [warning.id]);

    if (
      benign.includes(warning.code ?? '') &&
      ids.length > 0 &&
      ids.every((id) => id.includes('node_modules'))
    ) {
      return;
    }

    warn(warning);
  },
  plugins: [
    typescript({ tsconfig: './tsconfig.build.json' }),
    nodeResolve({ preferBuiltins: true, exportConditions: ['node'] }),
    commonjs(),
    json(),
    // Bundling strips the license notices of the dependencies it inlines,
    // which their licenses require us to keep. The build also fails if a
    // dependency's license is missing or outside this permissive set.
    license({
      thirdParty: {
        output: `dist/${entry}/licenses.txt`,
        allow: {
          test: '(MIT OR ISC OR BSD-2-Clause OR BSD-3-Clause OR Apache-2.0 OR 0BSD)',
          failOnUnlicensed: true,
          failOnViolation: true,
        },
      },
    }),
  ],
});

export default [bundle('main'), bundle('post')];
