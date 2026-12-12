import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capitalize, slugify } from '../src/strings.js';

test('capitalize uppercases the first letter', () => {
  assert.equal(capitalize('hello'), 'Hello');
});

test('capitalize rejects non-strings', () => {
  assert.throws(() => capitalize(5), TypeError);
});

test('slugify converts strings to URL-friendly slugs', () => {
  assert.equal(slugify('Hello World!'), 'hello-world');
});

test('slugify removes leading and trailing hyphens', () => {
  assert.equal(slugify('  Hello World!  '), 'hello-world');
  assert.equal(slugify('---Hello---World---'), 'hello-world');
});

test('slugify collapses multiple consecutive separators into one hyphen', () => {
  assert.equal(slugify('Hello   World'), 'hello-world');
  assert.equal(slugify('Hello!!!World'), 'hello-world');
});

test('slugify handles empty strings', () => {
  assert.equal(slugify(''), '');
});

test('slugify handles Unicode characters', () => {
  assert.equal(slugify('Café & Résumé'), 'cafe-resume');
  assert.equal(slugify('日本語'), '');
});

test('slugify rejects non-strings', () => {
  assert.throws(() => slugify(5), TypeError);
  assert.throws(() => slugify(null), TypeError);
  assert.throws(() => slugify(undefined), TypeError);
  assert.throws(() => slugify({}), TypeError);
});
