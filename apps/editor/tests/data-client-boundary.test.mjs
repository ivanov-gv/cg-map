import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import path from 'node:path';

const applicationRoot = new URL('..', import.meta.url);
const runtimeDirectory = new URL('src/', applicationRoot);
const dataClientDirectory = new URL('src/data-client/', applicationRoot);
const mapDataArtifactPattern = /(?:['"`])data\/(?:map\.json|map-catalog\.json|place-visibility(?:-policy)?\.json|editor-bundle\/)/;

function runtimeModules(directory) {
  return fileSystem.readdirSync(directory, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
    .map(entry => path.join(entry.parentPath, entry.name));
}

test('only the data client names canonical map-data artifact files', () => {
  const runtimeFiles = runtimeModules(runtimeDirectory);
  const violations = runtimeFiles.filter(filename => {
    if (filename.startsWith(dataClientDirectory.pathname)) return false;
    return mapDataArtifactPattern.test(fileSystem.readFileSync(filename, 'utf8'));
  });

  assert.deepEqual(violations, []);
});
