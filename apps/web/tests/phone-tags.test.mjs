import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {untaggedPhoneTests} from '../../../platform/tools/phone-tags.mjs';

// Each helper only chooses how to press something on each layout, so its test checks the same behavior on both.
const NEUTRAL_HELPERS = new Set(['closeCard']);

test('a phone-dependent web test is tagged, or a PR would not run it there', () => {
  const filesUnder = (directory, suffix) =>
    fs.readdirSync(directory, {withFileTypes: true}).flatMap(entry => {
      const filePath = path.join(directory, entry.name);
      if (entry.isDirectory()) return filesUnder(filePath, suffix);
      return entry.name.endsWith(suffix) ? [{filePath, text: fs.readFileSync(filePath, 'utf8')}] : [];
    });
  const testDirectory = path.resolve(import.meta.dirname, 'e2e');
  const sourceDirectory = path.resolve(import.meta.dirname, '../src');
  const helpers = filesUnder(testDirectory, '.mjs')
    .filter(({filePath}) => !filePath.endsWith('.spec.mjs'))
    .map(({text}) => text);
  const specs = [
    ...filesUnder(testDirectory, '.spec.mjs'),
    ...filesUnder(sourceDirectory, '.browser.test.js')
  ];
  for (const {filePath, text} of specs) {
    assert.deepEqual(untaggedPhoneTests(text, helpers, NEUTRAL_HELPERS), [], filePath);
  }
});

// Platform tests the workflow inputs; the web app tests that its phone project keeps the tagged default of both runs.
test('the web phone project runs only tagged phone tests', () => {
  const config = fs.readFileSync(new URL('../playwright.config.mjs', import.meta.url), 'utf8');
  assert.match(config, /const phoneFilter = \{grep: \/@phone\/, grepInvert: \/@desktop\/\}/);
  assert.match(config, /name: 'pages-mobile',\n\s*\.\.\.phoneFilter,/);
});
