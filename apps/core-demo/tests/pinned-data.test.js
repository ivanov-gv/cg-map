import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import path from 'node:path';
import {resolveDataRoot} from '../tools/data-root.mjs';

test('concept-app builds read the reviewed artifact from the selected data package', () => {
  const dataRoot = resolveDataRoot();
  const packageJSON = JSON.parse(fileSystem.readFileSync(path.join(dataRoot, 'package.json'), 'utf8'));
  assert.equal(packageJSON.name, '@ivanov-gv/map-data');
  const catalog = JSON.parse(fileSystem.readFileSync(path.join(dataRoot, 'artifacts/map-catalog.json')));
  assert.ok(catalog.entities.length > 0);
});
