import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capitalize } from '../src/strings.js';

test('capitalize uppercases the first letter', () => {
  assert.equal(capitalize('hello'), 'Hello');
});

test('capitalize rejects non-strings', () => {
  assert.throws(() => capitalize(5), TypeError);
});
