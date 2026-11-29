// Version 5 keeps a settlement point and its area in one file. The area names its settlement by identity, so a picker
// can choose it from the same file and a later deletion is refused while the area still points at it.
import {createElementWithText} from '../../shared/dom.js';
import {defaultBehavior} from '../shared/layer-behaviors.js';
import {propertyProblem} from '../shared/layer-rules.js';
import {
  entryEntityId,
  linkedEntries,
  linkFieldControl,
  linkTargetProblem
} from '../shared/link-targets.js';
import {openEntityPickerDialog} from '../shared/entity-picker.js';
import {objectName} from '../shared/object-names.js';
import {proposedFilesContext} from '../shared/proposed-entries.js';
import {retiredFieldProblem} from '../shared/version5-fields.js';
import {areaFacts} from '../green/layer-green.js';

const settlementsFile = 'settlements.geojson';
const retiredFields = ['municipality', 'rank'];
const isSettlement = feature => feature?.properties?.kind === 'settlement';
const isArea = feature => feature?.properties?.kind === 'settlement-area';
const settlementId = entry => entryEntityId(entry);

function propertyRules(context) {
  return context?.rules?.layers?.[settlementsFile]?.properties ?? {};
}

// Every area link resolves through the shared all-parts lookup: a split settlement owns its area as one object.
function areasOf(entry, context) {
  const entries = context.entriesOf(settlementsFile);
  return entries.filter(({feature}) => {
    if (!isArea(feature)) return false;
    const targets = linkedEntries(entries, feature.properties.settlementEntityId);
    return targets.some(target => target.key === entry.key);
  });
}

// A link names a settlement that must still exist in the same file; another area is not a settlement.
function settlementLinkProblem(feature, entries, context) {
  if (!isArea(feature)) return null;
  return linkTargetProblem({
    value: feature.properties.settlementEntityId,
    filename: settlementsFile,
    entries,
    field: 'settlementEntityId',
    label: 'a settlement',
    pattern: propertyRules(context).settlementEntityId?.pattern,
    required: true,
    allowed: isSettlement
  });
}

export function settlementEntryProblem({feature, before}, context) {
  if (!isSettlement(feature) && !isArea(feature)) return null;
  const retired = retiredFieldProblem(feature.properties, retiredFields, settlementsFile);
  if (retired) return retired;
  const contractProblem = propertyProblem(
    feature.properties,
    propertyRules(context),
    context.levels ?? new Set(),
    before?.properties ?? {}
  );
  return contractProblem ?? settlementLinkProblem(feature, context.entriesOf(settlementsFile), context);
}

function chooseSettlement(edit, onChosen) {
  const settlements = edit.context
    .entriesOf(settlementsFile)
    .filter(entry => isSettlement(entry.feature))
    .sort((first, second) =>
      objectName(first.feature, settlementsFile).localeCompare(objectName(second.feature, settlementsFile))
    );
  openEntityPickerDialog(
    'Choose a settlement',
    settlements.map(entry => ({label: objectName(entry.feature, settlementsFile), value: settlementId(entry)})),
    onChosen
  );
}

export function drawArea(edit) {
  const feature = edit.typedFeature();
  edit.context.startNew({
    label: `Area of ${feature.properties.name}`,
    filename: settlementsFile,
    shape: 'Polygon',
    // The area takes its name from the link; a second copy would be a second fact to keep in step.
    properties: {kind: 'settlement-area', settlementEntityId: feature.properties.entityId ?? edit.key}
  });
}

// Starting another feature closes the inspector, so an unsaved change to the parent must be settled first.
function goTo(edit, run) {
  if (edit.hasUnappliedEdit()) edit.showProblem('Apply or Cancel this edit first.');
  else run();
}

function renderSettlementExtras(container, edit) {
  const {context, isNew} = edit;
  if (isNew || context.isPhone()) return;
  const entry = context.findEntity(settlementsFile, settlementId(edit));
  const area = entry && areasOf(entry, context)[0];
  const run = area ? () => context.select(area) : () => drawArea(edit);
  container.append(buttonFor(edit, area ? 'Open its area' : 'Draw its area', run));
}

function areaTitle(feature, context) {
  const id = feature.properties.settlementEntityId;
  const settlement = id && context?.findEntity?.(settlementsFile, id);
  return settlement ? settlement.feature.properties.name : 'Unnamed area';
}

function renderAreaExtras(container, edit) {
  const id = edit.typedFeature().properties.settlementEntityId;
  const settlement = id && edit.context.findEntity(settlementsFile, id);
  if (settlement) {
    // areaTitle reads the link from an area; here the linked point carries its own name directly.
    const name = settlement.feature.properties.name ?? 'Unnamed settlement';
    container.append(buttonFor(edit, `Open ${name}`, () => edit.context.select(settlement)));
    return;
  }
  const note = createElementWithText('p', 'No settlement in this file belongs to this area.');
  note.className = 'hint';
  container.append(note);
}

function settlementDeletion(entry, context) {
  if (!isSettlement(entry.feature)) return {message: 'Delete this settlement area?', edits: []};
  const entries = context.entriesOf(settlementsFile);
  const parts = linkedEntries(entries, entryEntityId(entry)).filter(({feature}) => isSettlement(feature));
  const anotherPartRemains = parts.some(part => part.key !== entry.key);
  // A link names all parts of a split settlement, so one part can go while the others still answer it.
  if (anotherPartRemains) return {message: 'Delete this settlement part?', edits: []};
  const areas = areasOf(entry, context);
  if (areas.length === 0) return {message: 'Delete this settlement?', edits: []};
  const keys = areas.map(({key}) => key).join(', ');
  return {
    problem: `This settlement still has ${areas.length} area${areas.length === 1 ? '' : 's'}: ${keys}. ` +
      'Delete or move them first.'
  };
}

// partsOf resolves a link to every part of a split settlement, so both areas are named as the conflict.
function duplicateAreaProblem(proposed) {
  const owners = new Map();
  for (const entry of proposed.entriesOf(settlementsFile)) {
    if (!isArea(entry.feature)) continue;
    const targets = proposed.findEntities(settlementsFile, entry.feature.properties.settlementEntityId);
    if (targets.length === 0) continue;
    const ownerId = entryEntityId(targets[0]);
    const previous = owners.get(ownerId);
    if (previous) {
      const keys = [entry.key, previous.key].sort().join(' and ');
      return `${keys} are both areas of ${ownerId}; ${settlementsFile} allows at most one area per settlement.`;
    }
    owners.set(ownerId, entry);
  }
  return null;
}

// Apply, import and undo all judge the file the step would leave, not only the feature being edited.
export function settlementResultProblem(session, context, edits) {
  if ((context?.bundleVersion ?? 3) < 5) return null;
  if (!edits.some(edit => edit.filename === settlementsFile)) return null;
  const proposed = proposedFilesContext(session, edits, [settlementsFile]);
  const entries = proposed.entriesOf(settlementsFile);
  if (entries.length === 0) return null;
  let baseEntries = entries;
  try {
    baseEntries = session.baseEntries(settlementsFile);
  } catch {
    // A harness without base state still checks the proposed file against itself.
  }
  const baseByKey = new Map(baseEntries.map(entry => [entry.key, entry]));
  const proposedContext = {...context, ...proposed};
  for (const entry of entries) {
    const problem = settlementEntryProblem(
      {...entry, before: baseByKey.get(entry.key)?.feature ?? null},
      proposedContext
    );
    if (problem) return `${entry.key}: ${problem}`;
  }
  return duplicateAreaProblem(proposed);
}

function sections(feature) {
  if (isArea(feature)) {
    return [{title: 'Settlement area', fields: ['kind', 'settlementEntityId']}];
  }
  return [
    {title: 'Settlement', fields: ['kind', 'name', 'name:en', 'place', 'population', 'source']}
  ];
}

function buttonFor(edit, label, run) {
  const element = createElementWithText('button', label);
  element.type = 'button';
  element.onclick = () => goTo(edit, run);
  return element;
}

export const version5SettlementBehaviors = {
  [settlementsFile]: {
    ...defaultBehavior(settlementsFile, null, 5),
    kind: ({properties}) => (isArea({properties}) ? 'Settlement area' : 'Settlement'),
    title: (feature, context) =>
      isArea(feature) ? areaTitle(feature, context) : (feature.properties.name ?? 'Unnamed settlement'),
    sections,
    measures: (feature, before) => (isArea(feature) ? areaFacts(feature, before) : []),
    controls: edit => ({
      settlementEntityId: value =>
        linkFieldControl({
          field: 'settlementEntityId',
          openPicker: (_current, onChosen) => chooseSettlement(edit, onChosen)
        })(value)
    }),
    renderExtras: (container, edit) => {
      if (isArea(edit.typedFeature())) renderAreaExtras(container, edit);
      else renderSettlementExtras(container, edit);
    },
    problem: (change, context) => settlementEntryProblem(change, context),
    resultProblem: (edits, context) => settlementResultProblem(context.session, context, edits),
    deletion: settlementDeletion
  }
};
