// Every file that the build writes for the data client keeps to a schema: one of the pinned contracts where the file is
// theirs, and one of the Editor's own where the client invented the view.
import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import {pinnedContractsRoot} from '../../tests/pinned-contracts.mjs';

const clientDirectory = fileURLToPath(new URL('.', import.meta.url));
const dataDirectory = fileURLToPath(new URL('../../../../dist/editor/data/', import.meta.url));
// The pinned rules schema states no ID of its own.
const contractRulesId = 'https://github.com/ivanov-gv/cg-map/contracts/editor-layers/v2';

const readJSON = (directory, filename) => JSON.parse(fileSystem.readFileSync(path.join(directory, filename), 'utf8'));

function assertValid(schema, filename) {
  const validator = new Ajv2020({strict: false, validateFormats: false});
  validator.addSchema(readJSON(pinnedContractsRoot, 'editor-layers.schema.json'), contractRulesId);
  const validate = validator.compile(schema);
  assert.ok(validate(readJSON(dataDirectory, filename)), `${filename}: ${validator.errorsText(validate.errors)}`);
}

test('each view that the data client invents keeps to its own schema', () => {
  const viewFiles = {
    'editing-rules.schema.json': 'editing-rules.json',
    'map-archive.schema.json': 'map.json'
  };
  const schemaFiles = fileSystem.readdirSync(clientDirectory).filter(filename => filename.endsWith('.schema.json'));
  assert.deepEqual(schemaFiles.sort(), Object.keys(viewFiles).sort(), 'every schema here describes a built view');
  for (const [schemaFile, filename] of Object.entries(viewFiles)) assertValid(readJSON(clientDirectory, schemaFile), filename);
});

test('the files with a contract of their own keep to it', () => {
  const contractFiles = {
    'editor-bundle.schema.json': 'editor-bundle/manifest.json',
    'place-visibility.schema.json': 'place-visibility.json'
  };
  for (const [schemaFile, filename] of Object.entries(contractFiles)) {
    assertValid(readJSON(pinnedContractsRoot, schemaFile), filename);
  }
});
