// Reads the Editor's rules view from an unpacked map-contracts package: its editing rules, and what its file schemas add.
import fileSystem from 'node:fs';
import path from 'node:path';
import {canonicalEditingRules} from '../../src/data-client/editing-rules.js';

const readJSON = filename => JSON.parse(fileSystem.readFileSync(filename, 'utf8'));

// The bundle schema names the schema of each file by its ID, because a file's schema has versions.
function sourceSchemas(contractsRoot) {
  const schemas = fileSystem
    .readdirSync(contractsRoot)
    .filter(filename => filename.endsWith('.schema.json'))
    .map(filename => readJSON(path.join(contractsRoot, filename)));
  const schemaById = new Map(schemas.map(schema => [schema.$id, schema]));
  const bundleSchema = readJSON(path.join(contractsRoot, 'canonical-bundle.schema.json'));
  const files = Object.entries(bundleSchema.properties);
  return Object.fromEntries(files.map(([filename, {$ref}]) => [filename, schemaById.get($ref)]));
}

export const readEditingRules = (manifest, contractsRoot) =>
  canonicalEditingRules(manifest, readJSON(path.join(contractsRoot, 'editor-layers.json')), sourceSchemas(contractsRoot));
