import test from 'node:test';
import assert from 'node:assert/strict';
import { STRINGS } from '../src/i18n.js';

test('both languages have the same texts, none is empty', () => {
  assert.deepEqual(Object.keys(STRINGS.uk).sort(), Object.keys(STRINGS.en).sort());
  for (const [lang, t] of Object.entries(STRINGS)) for (const [k, v] of Object.entries(t)) assert.ok(String(v).trim(), `${lang}.${k}`);
});
