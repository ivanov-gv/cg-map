import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {assertDataClientExports} from '../tools/runtime-modules.mjs';

test('runtime data-client imports must name exports from their source module', () => {
  const sourceDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'web-data-client-'));
  const clientDirectory = path.join(sourceDirectory, 'data-client');
  fs.mkdirSync(clientDirectory);
  fs.writeFileSync(path.join(clientDirectory, 'map-data.js'), 'export function loadCatalog() {}\n');

  try {
    fs.writeFileSync(path.join(sourceDirectory, 'app.js'), "import {loadCatalog} from './data-client/map-data.js';\n");
    assert.doesNotThrow(() => assertDataClientExports(sourceDirectory));

    fs.writeFileSync(path.join(sourceDirectory, 'app.js'), "import {missingView} from './data-client/map-data.js';\n");
    assert.throws(() => assertDataClientExports(sourceDirectory), /missingView imported.*is not exported/);
  } finally {
    fs.rmSync(sourceDirectory, {recursive: true, force: true});
  }
});
