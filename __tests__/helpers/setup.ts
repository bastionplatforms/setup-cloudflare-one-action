/**
 * On a GitHub runner these point `@actions/core` at files, so outputs, state
 * and the job summary would bypass stdout and the paths tests set themselves.
 * Removed before any test runs, so local and CI runs behave the same.
 */
for (const name of [
  'GITHUB_OUTPUT',
  'GITHUB_STATE',
  'GITHUB_STEP_SUMMARY',
  'GITHUB_ENV',
  'GITHUB_PATH',
]) {
  Reflect.deleteProperty(process.env, name);
}
