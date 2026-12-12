#!/usr/bin/env node
// The factory's way to reach you. When the factory is unsure it writes factory-logs/questions/qN.md,
// reports status "waiting_on_human", and waits (default 60s) before deciding for itself.
//   node bin/answer.js <repo folder> <N> "your answer"
// Answering is a human touch: it is logged and counted in the heartbeat.
import fs from 'node:fs';
import path from 'node:path';
import { Logger } from '../src/log.js';

const [repo, n, ...rest] = process.argv.slice(2);
if (!repo || !n || !rest.length) {
  console.error('Usage: node bin/answer.js <repo folder> <N> "answer"');
  process.exit(2);
}
const dir = path.join(path.resolve(repo), 'factory-logs');
fs.mkdirSync(path.join(dir, 'answers'), { recursive: true });
fs.writeFileSync(path.join(dir, 'answers', `${n}.md`), rest.join(' '));
new Logger(dir).human(`answered question ${n}: ${rest.join(' ').slice(0, 200)}`);
console.log(`Answer ${n} recorded.`);
