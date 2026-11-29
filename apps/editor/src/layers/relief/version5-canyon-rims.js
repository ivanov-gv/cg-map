// Version 5 names the surface waterway a canyon rim follows. The rim keeps no copied river name or measured length:
// those would be a second copy of a fact the waterway already owns.
import {openEntityPickerDialog} from '../shared/entity-picker.js';
import {defaultBehavior} from '../shared/layer-behaviors.js';
import {propertyProblem} from '../shared/layer-rules.js';
import {entryEntityId, linkFieldControl, linkTargetProblem} from '../shared/link-targets.js';
import {objectName} from '../shared/object-names.js';
import {proposedFileEntries} from '../shared/proposed-entries.js';
import {retiredFieldProblem} from '../shared/version5-fields.js';

const rimFile = 'canyon-rims.geojson';
const surfaceFile = 'surface.geojson';
const riverKinds = ['river', 'stream', 'canal'];
const retiredFields = ['name', 'name:en', 'name:sr-Latn', 'river', 'riverName', 'lengthMetres'];

function propertyRules(context) {
  return context?.rules?.layers?.[rimFile]?.properties ?? {};
}

const isWaterway = feature =>
  riverKinds.includes(feature?.properties?.kind) && feature.geometry?.type === 'LineString';

function chooseRiver(edit, onChosen) {
  const rivers = edit.context
    .entriesOf(surfaceFile)
    .filter(entry => isWaterway(entry.feature))
    .sort((first, second) =>
      objectName(first.feature, surfaceFile).localeCompare(objectName(second.feature, surfaceFile))
    );
  openEntityPickerDialog(
    'Choose a river',
    rivers.map(entry => ({label: objectName(entry.feature, surfaceFile), value: entryEntityId(entry)})),
    onChosen
  );
}

export function canyonRimEntryProblem({feature, before}, context) {
  const retired = retiredFieldProblem(feature.properties, retiredFields, rimFile);
  if (retired) return retired;
  const contractProblem = propertyProblem(
    feature.properties,
    propertyRules(context),
    context.levels ?? new Set(),
    before?.properties ?? {}
  );
  return contractProblem ?? linkTargetProblem({
    value: feature.properties.riverEntityId,
    filename: surfaceFile,
    entries: context.entriesOf(surfaceFile),
    field: 'riverEntityId',
    label: 'a river, stream or canal',
    pattern: propertyRules(context).riverEntityId?.pattern,
    allowed: isWaterway
  });
}

// Deleting a waterway can leave a rim that names nothing, so every step touching either file judges the resulting pair.
export function canyonRimResultProblem(session, context, edits) {
  if ((context?.bundleVersion ?? 3) < 5) return null;
  if (!edits.some(({filename}) => filename === rimFile || filename === surfaceFile)) return null;
  const entries = proposedFileEntries(session, edits, rimFile);
  if (entries.length === 0) return null;
  let baseEntries = entries;
  try {
    baseEntries = session.baseEntries(rimFile);
  } catch {
    // A harness without base state still checks the proposed file against itself.
  }
  const baseByKey = new Map(baseEntries.map(entry => [entry.key, entry]));
  const proposedContext = {
    ...context,
    entriesOf: filename => (filename === surfaceFile ? proposedFileEntries(session, edits, surfaceFile) : [])
  };
  for (const entry of entries) {
    const problem = canyonRimEntryProblem(
      {...entry, before: baseByKey.get(entry.key)?.feature ?? null},
      proposedContext
    );
    if (problem) return `${entry.key}: ${problem}`;
  }
  return null;
}

export const version5CanyonRimBehaviors = {
  [rimFile]: {
    ...defaultBehavior(rimFile, null, 5),
    title: ({properties}) => (properties.bank ? `${properties.bank} bank` : 'Canyon edge'),
    sections: () => [{title: 'Canyon rim', fields: ['height', 'width', 'bank', 'riverEntityId']}],
    controls: edit => ({
      riverEntityId: value =>
        linkFieldControl({
          field: 'riverEntityId',
          openPicker: (_current, onChosen) => chooseRiver(edit, onChosen)
        })(value)
    }),
    problem: canyonRimEntryProblem,
    resultProblem: (edits, context) => canyonRimResultProblem(context.session, context, edits)
  }
};
