#!/usr/bin/env node
// Record any human action during a run (restart, token refresh, config tweak).
// The meeting rules say ALL human input must be logged and reported.
//   node bin/human.js <runDir> "restarted factory after laptop sleep"
import { Logger } from '../src/log.js';
const [dir, ...rest] = process.argv.slice(2);
if (!dir || !rest.length) {
  console.error('Usage: node bin/human.js <runDir> "what you did and why"');
  process.exit(2);
}
new Logger(dir).human(rest.join(' '));
