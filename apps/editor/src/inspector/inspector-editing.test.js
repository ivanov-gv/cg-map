import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// The review of Apply was about which entry point it calls, not about a message a browser case can see. Reading the
// module here keeps that wiring honest: the dispatcher is the one place step-wide validators are registered.
test('Apply judges a step through the shared result dispatcher', () => {
  const source = readFileSync(new URL('./inspector-editing.js', import.meta.url), 'utf8');
  assert.match(source, /resultProblemForEdits\(edits, this\.#context\.behaviorContext\(\)\)/);
  assert.doesNotMatch(source, /placeLinkResultProblemForEdits/);
});
