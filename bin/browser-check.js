#!/usr/bin/env node
// Click through an app in the Chrome or Edge you already have, and take a screenshot. No downloads.
//
//   node bin/browser-check.js --url http://localhost:5173 --expect "Sign in" --click "text=Sign in" --shot out/login.png
//
// Steps run in the order given: --url --click <css | text=Words> --type "<css>=<text>" --expect "<text>"
//   --wait <ms> --shot <file.png>.  A final screenshot is taken if none was asked for (browser-check.png).
// Exit code 0 = every step worked and the page raised no script errors; 1 = a step failed; 2 = no browser.
// Set FACTORY_BROWSER to the browser .exe to force one.
import { Browser, findBrowser } from '../src/browser.js';

const argv = process.argv.slice(2);
const steps = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--help') {
    console.log('Usage: node bin/browser-check.js --url <url> [--click <css|text=Words>] [--type "<css>=<text>"] [--expect "<text>"] [--wait <ms>] [--shot <file.png>] ...');
    process.exit(0);
  }
  if (a.startsWith('--')) steps.push([a.slice(2), argv[++i]]);
}
if (!steps.some(([k]) => k === 'url')) {
  console.error('Give --url <address>. Use --help for the steps.');
  process.exit(2);
}
if (!findBrowser()) {
  console.error('No Chrome or Edge found. Set FACTORY_BROWSER to the browser executable.');
  process.exit(2);
}
if (!steps.some(([k]) => k === 'shot')) steps.push(['shot', 'browser-check.png']);

const b = new Browser();
let failed = '';
try {
  await b.launch();
  for (const [k, v] of steps) {
    if (k === 'url') await b.goto(v);
    else if (k === 'click') await b.click(v);
    else if (k === 'type') {
      const at = v.indexOf('=');
      await b.type(v.slice(0, at), v.slice(at + 1));
    } else if (k === 'expect') await b.expectText(v);
    else if (k === 'wait') await new Promise((r) => setTimeout(r, Number(v) || 500));
    else if (k === 'shot') console.log(`screenshot: ${await b.screenshot(v)}`);
    else throw new Error(`unknown step --${k}`);
    console.log(`ok   ${k} ${v ?? ''}`);
  }
  const title = await b.eval('document.title');
  console.log(`page title: ${title}`);
} catch (e) {
  failed = e.message;
  console.log(`FAIL ${failed}`);
  try {
    console.log(`screenshot: ${await b.screenshot('browser-check-failed.png')}`);
  } catch {}
}
if (b.consoleErrors.length) console.log(`script errors on the page (${b.consoleErrors.length}): ${b.consoleErrors.slice(0, 3).join(' | ').slice(0, 300)}`);
await b.close();
process.exit(failed || b.consoleErrors.length ? 1 : 0);
