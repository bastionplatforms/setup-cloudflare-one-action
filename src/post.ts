import * as core from '@actions/core';

import { errorMessage } from './lib/errors.js';
import { cleanup } from './cleanup.js';

try {
  await cleanup();
} catch (error) {
  // Cleanup already downgrades its own failures to warnings; anything reaching
  // here is unexpected, and still must not turn a passing job red.
  core.warning(`Cloudflare One cleanup did not complete: ${errorMessage(error)}`);
}
