// Runs the changes of a session through the importer of the exact map-data version that this app pins. It checks shapes
// with Python, so it needs the packages of that version's tools/requirements.txt. PYTHON may name the interpreter.
import fileSystem from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {applyPendingChangeset} from '@ivanov-gv/map-data/tools/pending-bundle.mjs';
import {buildChangeset} from '../src/editing/changeset.js';
import {fixtureBundle} from './e2e/fixture-city.mjs';
import {pinnedContractsRoot} from './pinned-contracts.mjs';
import {pinnedRules} from './pinned-rules.mjs';

const envelope = {
  id: 'editor-importer-test',
  createdAt: '2026-12-01T10:00:00.000Z',
  author: 'Editor test',
  reason: 'Acceptance by the importer'
};

// Applies a changeset to a copy of the fixture city and returns its files afterwards. It throws what the importer refuses.
export function importedIntoCity(changeset) {
  const directory = fileSystem.mkdtempSync(path.join(os.tmpdir(), 'editor-importer-'));
  try {
    for (const [filename, text] of fixtureBundle().files) fileSystem.writeFileSync(path.join(directory, filename), text);
    applyPendingChangeset(changeset, directory, {contractsDirectory: pinnedContractsRoot, recordCorrections: false});
    const readBack = filename => JSON.parse(fileSystem.readFileSync(path.join(directory, filename), 'utf8'));
    return new Map([...fixtureBundle().files.keys()].map(filename => [filename, readBack(filename)]));
  } finally {
    fileSystem.rmSync(directory, {recursive: true, force: true});
  }
}

// The Editor refuses a new object that lacks a required fact, or states one that only an import may. These rules let both
// through, for tests that ask what the importer says about it.
const withoutLimitsOnFacts = ({required: _required, requiredForKinds: _requiredForKinds, addOnly: _addOnly, ...rule}) => rule;
const withoutLimits = fileRule => {
  const properties = Object.entries(fileRule.properties).map(([name, rule]) => [name, withoutLimitsOnFacts(rule)]);
  return {...fileRule, properties: Object.fromEntries(properties)};
};
const layersForNewFacts = Object.entries(pinnedRules.layers).map(([filename, rule]) => [filename, withoutLimits(rule)]);
export const rulesForNewFacts = {...pinnedRules, layers: Object.fromEntries(layersForNewFacts)};

// Exports the changes of a city session as the app does, and applies them.
export async function importSession({session, sources}, rules = pinnedRules) {
  const changeset = await buildChangeset(session, sources, envelope, rules);
  return {changeset, files: importedIntoCity(changeset)};
}
