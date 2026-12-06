import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import path from 'node:path';

const repositoryRoot = path.resolve(import.meta.dirname, '../..');
const missingDataRoot = path.join(repositoryRoot, '.build', 'missing-data-root');

test('the integration Web build ignores the integration data root', () => {
  assert.doesNotThrow(() => {
    execFileSync('make', ['--no-print-directory', '-C', 'tests', 'build-web'], {
      cwd: repositoryRoot,
      env: {...process.env, MAP_DATA_ROOT: missingDataRoot},
      stdio: 'pipe'
    });
  });
});
