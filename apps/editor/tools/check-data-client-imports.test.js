import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {checkDataClientImports} from './check-data-client-imports.mjs';

test('named data-client imports must exist in the imported module', t => {
  const appRoot = fileSystem.mkdtempSync(path.join(os.tmpdir(), 'editor-data-client-'));
  t.after(() => fileSystem.rmSync(appRoot, {recursive: true, force: true}));

  const clientDirectory = path.join(appRoot, 'src/data-client');
  fileSystem.mkdirSync(clientDirectory, {recursive: true});
  fileSystem.writeFileSync(path.join(clientDirectory, 'client.js'), 'export const available = true;\n');
  fileSystem.writeFileSync(
    path.join(appRoot, 'src/app.js'),
    "import {available, missing} from './data-client/client.js';\n"
  );

  assert.deepEqual(checkDataClientImports(appRoot), [
    'src/app.js:1:20: "missing" is not exported by "src/data-client/client.js"'
  ]);
});