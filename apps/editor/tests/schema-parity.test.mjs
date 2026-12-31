// The importer checks every finished file against its schema, and refuses a whole changeset for one fact that breaks it.
// So this fills in and clears every field that a form offers, on one object of each kind in the fixture city, and proves
// that what the Editor would record keeps to the schema of its file. Lines are left out: their file holds records of its
// own form and no features, and import-buildings.test.mjs gives their edits to the importer itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import {registerLayers} from '../src/app/register-layers.js';
import {isFormField, propertiesFromForm} from '../src/inspector/property-form.js';
import {behaviorOf} from '../src/layers/shared/layer-behaviors.js';
import {featureProblem, propertyRulesOf, withFactsOfItsKind} from '../src/layers/shared/layer-rules.js';
import {objectTypeOf} from '../src/layers/shared/object-types.js';
import {sourceFiles} from '../src/source-data/source-bundle.js';
import {kindOf, transitFile} from '../src/source-data/source-records.js';
import {fixtureBundle} from './e2e/fixture-city.mjs';
import {pinnedContractsRoot} from './pinned-contracts.mjs';
import {pinnedRules} from './pinned-rules.mjs';
import {behaviorContextOf, citySession} from './session-support.mjs';

registerLayers();

const readContract = filename => JSON.parse(fileSystem.readFileSync(path.join(pinnedContractsRoot, filename), 'utf8'));
const contractFiles = fileSystem.readdirSync(pinnedContractsRoot).filter(filename => filename.endsWith('.schema.json'));
const contracts = contractFiles.map(readContract).filter(({$id}) => $id);
const schemaIds = readContract('canonical-bundle.schema.json').properties;
const mapFiles = sourceFiles.filter(filename => filename !== transitFile);
const documents = new Map(mapFiles.map(filename => [filename, JSON.parse(fixtureBundle().files.get(filename))]));

const validator = new Ajv2020({strict: false, validateFormats: false});
for (const contract of contracts) validator.addSchema(contract);

function schemaProblem(filename, feature) {
  const validate = validator.getSchema(schemaIds[filename].$ref);
  return validate({...documents.get(filename), features: [feature]}) ? null : validator.errorsText(validate.errors);
}

const sampleTexts = ['Test 1', '12', '12A', 'https://example.com', '+382 20 123 456', 'a@b.me', 'M-2', 'Q42', 'en:Test', 'yes'];

// Something that the rules allow and that the object does not say yet, as the text of its field.
function otherValue(propertyRule, currentValue) {
  const {type, minimum = 0, multipleOf = 1} = propertyRule;
  const isNumber = ['integer', 'number'].includes(type);
  const numbers = isNumber ? [minimum + multipleOf, minimum + 2 * multipleOf] : null;
  const candidates = propertyRule.enum ?? numbers ?? (type === 'boolean' ? ['true', 'false'] : sampleTexts);
  const isAllowed = value => !propertyRule.pattern || new RegExp(propertyRule.pattern).test(value);
  return candidates.map(String).find(value => value !== String(currentValue) && isAllowed(value));
}

// One object of each kind and shape in a file.
function objectsOfEachKind(session, filename) {
  const roleOf = ({feature}) => `${kindOf(feature)} ${feature.geometry?.type}`;
  return [...new Map(session.workingEntries(filename).map(entry => [roleOf(entry), entry])).values()];
}

const editOf = ({filename, key}, feature, context) =>
  ({filename, key, isNew: false, context, extras: {}, origins: null, feature});

// What Apply would record for one field with this text, or null when the Editor refuses it.
function recordedFeature(entry, name, text, propertyRules, context) {
  const {filename, key, feature} = entry;
  const fileRule = pinnedRules.layers[filename];
  const properties = propertiesFromForm(feature.properties, {[name]: text}, propertyRules);
  const filledIn = {...feature, properties};
  const edited = name === 'kind' ? withFactsOfItsKind(filledIn, fileRule) : filledIn;
  const behavior = behaviorOf(filename, edited);
  const prepared = behavior.prepared(edited, context, editOf(entry, edited, context));
  const change = {filename, key, feature: prepared, before: feature, extras: {}, origins: null};
  return featureProblem(prepared, fileRule, feature) || behavior.problem(change, context) ? null : prepared;
}

// The other kinds that a form offers: a road can become a path, but not a street or a turn rule.
function otherKinds({filename, feature}, {enum: kinds}) {
  const asKind = kind => ({...feature, properties: {...feature.properties, kind}});
  const isSameType = kind => objectTypeOf(filename, asKind(kind)) === objectTypeOf(filename, feature);
  return kinds.filter(kind => kind !== kindOf(feature) && isSameType(kind));
}

function fieldEditsOf(entry, context) {
  const {filename, feature} = entry;
  const propertyRules = propertyRulesOf(feature, pinnedRules.layers[filename], false);
  // Without sections of its own, a form offers every field that the rules allow.
  const sections = behaviorOf(filename, feature).sections(feature, editOf(entry, feature, context));
  const offeredNames = sections?.flatMap(section => section.fields) ?? Object.keys(propertyRules);
  const fields = Object.entries(propertyRules)
    .filter(([name, propertyRule]) => offeredNames.includes(name) && isFormField(propertyRule));
  return fields.flatMap(([name, propertyRule]) => {
    const currentValue = feature.properties[name];
    const newTexts = name === 'kind' ? otherKinds(entry, propertyRule) : [otherValue(propertyRule, currentValue)];
    const texts = currentValue === undefined ? newTexts : [...newTexts, ''];
    return texts.map(text => ({name, text, recorded: recordedFeature(entry, name, text, propertyRules, context)}));
  });
}

for (const filename of mapFiles) {
  test(`every field that the form of an object in ${filename} takes keeps to the schema of the file`, () => {
    const {session} = citySession();
    const context = behaviorContextOf(session);
    let recordedCount = 0;
    for (const entry of objectsOfEachKind(session, filename)) {
      assert.equal(schemaProblem(filename, entry.feature), null, `${filename} ${kindOf(entry.feature)} of the fixture`);
      for (const {name, text, recorded} of fieldEditsOf(entry, context)) {
        if (!recorded) continue;
        recordedCount += 1;
        assert.equal(schemaProblem(filename, recorded), null, `${kindOf(entry.feature)} ${name} = "${text}"`);
      }
    }
    assert.ok(recordedCount > 0, 'the forms of this file take something');
  });
}
