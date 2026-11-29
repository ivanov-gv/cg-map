// Version 5 stores contours and summits in one file, so the height rule is judged there. An `ele` is an owner-set fact:
// it is never filled from a device or a check field, and it must stay above every closed contour around the summit.
import {createElementWithText} from '../../shared/dom.js';
import {roundedCoordinate} from '../../geometry/geometry-editing.js';
import {defaultBehavior} from '../shared/layer-behaviors.js';
import {propertyProblem} from '../shared/layer-rules.js';
import {linkFieldControl, linkTargetProblem} from '../shared/link-targets.js';
import {positionFieldControl} from '../shared/position-field.js';
import {proposedFileEntries} from '../shared/proposed-entries.js';
import {chooseStreet} from '../shared/street-picker.js';
import {storedPositionFeatures} from '../shared/stored-position-tools.js';
import {retiredFieldProblem} from '../shared/version5-fields.js';
import {crossesContours, isClosedLine, keptClosed, surrounds} from './contour-rules.js';

const reliefFile = 'relief.geojson';
const roadsFile = 'roads.geojson';
const retiredFields = [
  'index',
  'demElevation',
  'surroundingDemElevation',
  'enclosingContourElevation',
  'heightCheck',
  'mismatch',
  'mismatchReasons'
];
const smallestDragFraction = 1 / 256;
const crossingMessage = 'Contour lines never cross.';
const isContour = feature => feature?.properties?.kind === 'contour';
const isSummit = feature => feature?.properties?.kind === 'summit';

function propertyRules(context) {
  return context?.rules?.layers?.[reliefFile]?.properties ?? {};
}

// The key belongs to the entry, not to its place in the list: filtering contours first shifts every later index.
const otherContourLines = (key, entries) =>
  entries
    .filter(entry => isContour(entry.feature) && entry.key !== key)
    .map(({feature}) => feature.geometry?.coordinates ?? []);

const enclosingContours = (coordinate, entries) =>
  entries.filter(({feature}) => {
    const line = feature.geometry?.coordinates;
    return isContour(feature) && Array.isArray(line) && isClosedLine(line) && surrounds(line, coordinate);
  });

const contourName = entry =>
  `${entry.feature.properties.name ? `${entry.feature.properties.name} ` : ''}` +
  `${entry.feature.properties.elevation} m contour (${entry.key})`;

export function summitResultProblem({feature}, context) {
  if (!isSummit(feature)) return null;
  const {ele} = feature.properties;
  if (ele === undefined || ele === null || !Number.isFinite(ele)) return null;
  const coordinate = feature.geometry?.coordinates;
  if (!Array.isArray(coordinate)) return null;
  const contours = enclosingContours(coordinate, context.entriesOf(reliefFile));
  const highest = contours.reduce((top, entry) =>
    top === null || entry.feature.properties.elevation > top.feature.properties.elevation ? entry : top, null);
  if (highest === null || ele > highest.feature.properties.elevation) return null;
  return `A summit here must be higher than ${contourName(highest)}, the highest contour around it.`;
}

function summitsBelow(line, elevation, entries) {
  return entries.filter(({feature}) => {
    if (!isSummit(feature) || !isClosedLine(line)) return false;
    const {ele} = feature.properties;
    return (
      Number.isFinite(ele) &&
      ele <= elevation &&
      surrounds(line, feature.geometry?.coordinates ?? [])
    );
  });
}

// A new part of a contour cannot pass another contour or a summit it would put below its own height.
export function contourEntryProblem({key, feature, before}, context) {
  if (!isContour(feature)) return null;
  const retired = retiredFieldProblem(feature.properties, retiredFields, reliefFile);
  if (retired) return retired;
  const contractProblem = propertyProblem(
    feature.properties,
    propertyRules(context),
    context.levels ?? new Set(),
    before?.properties ?? {}
  );
  if (contractProblem) return contractProblem;
  const entries = context.entriesOf(reliefFile);
  const previousLine = before?.geometry?.coordinates;
  const line = feature.geometry?.coordinates ?? [];
  if (crossesContours(line, previousLine, otherContourLines(key, entries))) {
    return crossingMessage;
  }
  const knownBefore = before ? summitsBelow(previousLine ?? [], before.properties.elevation, entries) : [];
  const knownKeys = new Set(knownBefore.map(({key}) => key));
  const summit = summitsBelow(line, feature.properties.elevation, entries).find(entry => !knownKeys.has(entry.key));
  if (!summit) return null;
  const {name, ele} = summit.feature.properties;
  return `${name || 'A summit'} inside this line is ${ele} m, so the line must be lower.`;
}

// A street link names a street object that still exists; an icon point and business tags are owner-set facts.
function summitEntryProblem({feature, before}, context) {
  if (!isSummit(feature)) return null;
  const retired = retiredFieldProblem(feature.properties, retiredFields, reliefFile);
  if (retired) return retired;
  const contractProblem = propertyProblem(
    feature.properties,
    propertyRules(context),
    context.levels ?? new Set(),
    before?.properties ?? {}
  );
  if (contractProblem) return contractProblem;
  return linkTargetProblem({
    value: feature.properties['addr:streetEntityId'],
    filename: roadsFile,
    entries: context.entriesOf(roadsFile),
    field: 'addr:streetEntityId',
    label: 'a street object',
    pattern: propertyRules(context)['addr:streetEntityId']?.pattern,
    allowed: ({properties}) => properties.kind === 'street'
  });
}

export function reliefEntryProblem(change, context) {
  const contourProblem = contourEntryProblem(change, context);
  if (contourProblem) return contourProblem;
  const summitProblem = summitEntryProblem(change, context);
  return summitProblem ?? summitResultProblem(change, context);
}

function lineBetween(previousLine, line, fraction) {
  return previousLine.map((point, index) =>
    roundedCoordinate([0, 1].map(axis => point[axis] + (line[index][axis] - point[axis]) * fraction))
  );
}

function farthestAllowedLine(previousLine, line, isCrossing) {
  let allowed = previousLine;
  let fraction = 0;
  for (let stepSize = 0.5; stepSize > smallestDragFraction; stepSize /= 2) {
    const candidate = lineBetween(previousLine, line, fraction + stepSize);
    if (isCrossing(candidate)) continue;
    fraction += stepSize;
    allowed = candidate;
  }
  return allowed;
}

function limitedContour(geometry, {key, previousGeometry}, context) {
  const previousLine = previousGeometry.coordinates;
  const line = keptClosed(geometry.coordinates, previousLine);
  const otherLines = otherContourLines(key, context.entriesOf(reliefFile));
  const isCrossing = candidate => crossesContours(candidate, previousLine, otherLines);
  if (!isCrossing(line)) return {...geometry, coordinates: line};
  return {...geometry, coordinates: farthestAllowedLine(previousLine, line, isCrossing)};
}

function renderSummitExtras(container, {feature, context}) {
  if (!isSummit(feature) || !feature.geometry) return;
  const contours = enclosingContours(feature.geometry.coordinates, context.entriesOf(reliefFile));
  const height = contours.reduce(
    (top, entry) => Math.max(top, entry.feature.properties.elevation ?? -Infinity),
    -Infinity
  );
  const text =
    contours.length === 0
      ? 'No closed contour around this summit.'
      : `Contours around it reach ${height} m, so its ele must be higher.`;
  const note = createElementWithText('p', text);
  note.className = 'hint';
  container.append(note);
}

// Apply, import and undo judge the whole relief file: moving a contour can invalidate a summit that was not edited.
export function reliefResultProblem(session, context, edits) {
  if ((context?.bundleVersion ?? 3) < 5) return null;
  if (!edits.some(edit => edit.filename === reliefFile)) return null;
  const entries = proposedFileEntries(session, edits, reliefFile);
  if (entries.length === 0) return null;
  let baseEntries = entries;
  try {
    baseEntries = session.baseEntries(reliefFile);
  } catch {
    // A harness without base state still checks the proposed file against itself.
  }
  const baseByKey = new Map(baseEntries.map(entry => [entry.key, entry]));
  const entriesInStep = filename => {
    if (filename === reliefFile) return entries;
    if (filename === roadsFile) return context.entriesOf(roadsFile);
    return [];
  };
  const proposedContext = {...context, entriesOf: entriesInStep};
  for (const entry of entries) {
    const before = baseByKey.get(entry.key)?.feature ?? null;
    const problem = reliefEntryProblem({...entry, before}, proposedContext);
    if (problem) return `${entry.key}: ${problem}`;
  }
  return null;
}

function contourTitle({properties}) {
  return properties.name ? `${properties.name} · ${properties.elevation} m` : `${properties.elevation} m contour`;
}

export function reliefPreviewFeatures(publishedLayer, features) {
  const kind = publishedLayer?.['source-layer'] === 'summits' ? 'summit' : 'contour';
  return features.filter(feature => feature.properties.kind === kind);
}

function sections(feature) {
  if (isSummit(feature)) {
    return [
      {title: 'Summit', fields: ['kind', 'name', 'name:en', 'ele', 'natural', 'visibilityOverride']},
      {
        title: 'Business',
        fields: [
          'poiKind', 'iconPoint', 'name:sr-Latn', 'addr:streetEntityId', 'addr:housenumber', 'phone', 'website',
          'email', 'opening_hours', 'wheelchair', 'cuisine', 'wikidata', 'wikipedia', 'level'
        ],
        isCollapsed: feature.properties.poiKind === undefined
      }
    ];
  }
  return [{title: 'Contour', fields: ['kind', 'elevation']}];
}

function controls(edit) {
  return {
    iconPoint: positionFieldControl('iconPoint', edit, {
      prompt: 'Where should the summit icon point go?'
    }),
    'addr:streetEntityId': value =>
      linkFieldControl({
        field: 'addr:streetEntityId',
        openPicker: (_current, onChosen) => chooseStreet(edit.context.entriesOf(roadsFile), onChosen)
      })(value)
  };
}

function summitTools(feature, edit) {
  if (!isSummit(edit?.typedFeature?.() ?? feature)) return [];
  return [
    {
      label: feature.properties.iconPoint === undefined ? 'Place icon point' : 'Move icon point',
      run: async () => {
        const coordinate = await edit.context.pickPoint('Where should the summit icon point go?');
        if (!coordinate || !edit.isOpen()) return;
        const typed = edit.typedFeature();
        if (typed.properties.poiKind === undefined) {
          edit.showProblem('Choose a POI kind before placing its icon.');
          return;
        }
        edit.setProperties({iconPoint: coordinate});
      }
    }
  ];
}

export const version5ReliefBehaviors = {
  [reliefFile]: {
    ...defaultBehavior(reliefFile, null, 5),
    kind: ({properties}) => (isSummit({properties}) ? 'Summit' : 'Contour'),
    title: feature => (isSummit(feature) ? feature.properties.name || 'Summit' : contourTitle(feature)),
    sections,
    controls,
    tools: summitTools,
    // Version 5 has no phone height tool: an absent ele stays absent rather than being filled from the device.
    problem: reliefEntryProblem,
    resultProblem: (edits, context) => reliefResultProblem(context.session, context, edits),
    limitedGeometry: limitedContour,
    closesLines: true,
    isReshapable: context => !context.isPhone(),
    renderExtras: renderSummitExtras,
    storedPositions: entries => storedPositionFeatures(entries, ['iconPoint']),
    previewFeatures: reliefPreviewFeatures
  }
};
