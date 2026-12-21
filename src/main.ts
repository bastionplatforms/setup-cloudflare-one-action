import * as core from '@actions/core';

import { errorMessage } from './lib/errors.js';
import { run } from './run.js';

try {
  await run();
} catch (error) {
  core.setFailed(errorMessage(error));
}
