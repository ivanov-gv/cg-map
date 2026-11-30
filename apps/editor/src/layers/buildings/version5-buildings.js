// Version 5 keeps buildings, their addresses, their owner-set label facts and their entrances in one file. A link names
// another object by ID; a position is stored on its owner; an entrance stays on the outline it belongs to.
import {createElementWithText} from '../../shared/dom.js';
import {isInside} from '../../geometry/interior-point.js';
import {coordinateResolutionDegrees, translateGeometry} from '../../geometry/geometry-editing.js';
import {nearestPointOnOutline} from '../../geometry/geometry-measures.js';
import {buildingPreviewFeatures} from '../../map-tools/basemap-layers.js';
import {defaultBehavior} from '../shared/layer-behaviors.js';
import {propertyProblem} from '../shared/layer-rules.js';
import {
  entryEntityId,
  isBuildingTarget,
  isStreetTarget,
  linkedEntries,
  linkedEntry,
  linkFieldControl,
  linkTargetProblem,
  mapLinkPicker
} from '../shared/link-targets.js';
import {proposedFileEntries} from '../shared/proposed-entries.js';
import {positionFieldControl} from '../shared/position-field.js';
import {storedPositionFeatures, storedPositionTools} from '../shared/stored-position-tools.js';
import {chooseStreet} from '../shared/street-picker.js';

const buildingsFile = 'buildings.geojson';
const roadsFile = 'roads.geojson';
const outlineToleranceMetres = 1;
// A corner's offset can differ from the common offset by one coordinate step after rounding;
// an extra half-step accommodates floating-point noise.
const roundingToleranceDegrees = coordinateResolutionDegrees * 1.5;
const derivedFields = ['osm_id', 'footprintIndex', 'addr:street', 'address_sources'];
const positionWords = {
  labelPoint: {
    label: 'Move label point',
    placeLabel: 'Place label point',
    prompt: 'Where should the building label point go?'
  },
  iconPoint: {
    label: 'Move icon point',
    placeLabel: 'Place icon point',
    prompt: 'Where should the business icon point go?'
  }
};

const isBuilding = feature => feature?.properties?.kind === 'building';
const isEntrance = feature => feature?.properties?.kind === 'entrance';
const isValidPosition = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
const ringsOf = geometry =>
  geometry?.type === 'Polygon'
    ? geometry.coordinates
    : geometry?.type === 'MultiPolygon'
      ? geometry.coordinates.flat()
      : [];
const roundedCoordinate = coordinate => coordinate.map(value => Math.round(value * 1e7) / 1e7);
const entranceName = entry => entry.feature.properties.ref ?? entry.feature.properties.entrance ?? entry.key;

// Returns whether corresponding corners share the inferred translation within rounding tolerance.
function hasCommonOffset(beforeRings, afterRings, offset) {
  return beforeRings.every((ring, ringIndex) => {
    const afterRing = afterRings[ringIndex];
    if (ring.length !== afterRing.length) return false;
    return ring.every((corner, coordinateIndex) => {
      const afterCorner = afterRing[coordinateIndex];
      return [0, 1].every(axis => {
        const cornerOffset = afterCorner[axis] - corner[axis];
        const offsetDifference = Math.abs(cornerOffset - offset[axis]);
        return offsetDifference < roundingToleranceDegrees;
      });
    });
  });
}

// A whole move keeps every entrance on its original edge; only a reshaped outline needs re-projection.
function wholeOffset(before, after) {
  const beforeRings = ringsOf(before);
  const afterRings = ringsOf(after);
  if (beforeRings.length === 0 || beforeRings.length !== afterRings.length) return null;
  const [firstRing, nextRing] = [beforeRings[0], afterRings[0]];
  if (firstRing.length === 0 || firstRing.length !== nextRing.length) return null;
  const offset = [0, 1].map(axis => nextRing[0][axis] - firstRing[0][axis]);
  return hasCommonOffset(beforeRings, afterRings, offset) ? offset : null;
}

function entrancesOfBuilding(buildingId, entries) {
  return entries.filter(
    entry => isEntrance(entry.feature) && entry.feature.properties.buildingEntityId === buildingId
  );
}

function entranceProblem({feature}, context) {
  const coordinate = feature.geometry?.coordinates;
  if (!isValidPosition(coordinate)) return 'An entrance needs a WGS84 position.';
  const buildings = linkedEntries(context.entriesOf(buildingsFile), feature.properties.buildingEntityId).filter(
    entry => isBuildingTarget(entry.feature)
  );
  if (buildings.length === 0) return null;
  const outlines = buildings.map(entry => ringsOf(entry.feature.geometry)).filter(rings => rings.length > 0);
  if (outlines.length === 0) return 'Its building needs an outline.';
  const onOutline = outlines.some(
    rings => nearestPointOnOutline(coordinate, rings).distanceMetres <= outlineToleranceMetres
  );
  return onOutline ? null : 'An entrance must lie on its building outline.';
}

// A street link may name only a street object that still exists in the roads file.
function streetLinkProblem(feature, context) {
  return linkTargetProblem({
    value: feature.properties['addr:streetEntityId'],
    filename: roadsFile,
    entries: context.entriesOf(roadsFile),
    field: 'addr:streetEntityId',
    label: 'a street object',
    pattern: storedIdPattern(context, 'addr:streetEntityId'),
    allowed: isStreetTarget
  });
}

// The active contract rules, never a copy kept in this behavior.
function buildingPropertyRules(context) {
  return context?.rules?.layers?.[buildingsFile]?.properties ?? {};
}

function storedIdPattern(context, field) {
  return buildingPropertyRules(context)[field]?.pattern;
}

// Checks one feature against the file it would leave behind. Field shapes come from the selected contract rules; these
// are the relations between fields and objects that only this file can judge.
export function buildingEntryProblem({feature, before}, context) {
  const {properties} = feature;
  const {kind, labelPoint, iconPoint} = properties;
  if (kind === 'building' && ringsOf(feature.geometry).length === 0) return 'A building needs a polygon.';
  if (kind === 'entrance' && feature.geometry?.type !== 'Point') return 'An entrance needs a point.';
  const derivedField = derivedFields.find(name => properties[name] !== undefined);
  if (derivedField) return `${derivedField} is a derived copy and cannot be stored.`;
  const contractProblem = propertyProblem(
    properties,
    buildingPropertyRules(context),
    context.levels ?? new Set(),
    before?.properties ?? {}
  );
  if (contractProblem) return contractProblem;
  if (kind === 'entrance') {
    const buildingLinkProblem = linkTargetProblem({
      value: properties.buildingEntityId,
      filename: buildingsFile,
      entries: context.entriesOf(buildingsFile),
      field: 'buildingEntityId',
      label: 'a building',
      pattern: storedIdPattern(context, 'buildingEntityId'),
      required: true,
      allowed: isBuildingTarget
    });
    if (buildingLinkProblem) return buildingLinkProblem;
  } else if (isBuilding(feature)) {
    const rings = ringsOf(feature.geometry);
    if (labelPoint !== undefined && (!isValidPosition(labelPoint) || !isInside(labelPoint, rings))) {
      return 'labelPoint must lie inside the building.';
    }
    if (iconPoint !== undefined && (!isValidPosition(iconPoint) || !isInside(iconPoint, rings))) {
      return 'iconPoint must lie inside the building.';
    }
  }
  return streetLinkProblem(feature, context);
}

export function buildingProblem(change, context) {
  return buildingEntryProblem(change, context) ?? (isEntrance(change.feature) ? entranceProblem(change, context) : null);
}

// Entrances point at a building, and every address points at a street. A later delete can break either link.
export function buildingResultProblem(entries, baseEntries = entries, roadEntries = [], hostContext = {}) {
  const context = {
    ...hostContext,
    entriesOf: filename =>
      filename === buildingsFile ? entries : filename === roadsFile ? roadEntries : []
  };
  const buildingIds = new Set(entries.filter(({feature}) => isBuilding(feature)).map(entry => entryEntityId(entry)));
  for (const entry of entries.filter(({feature}) => isEntrance(feature))) {
    if (!buildingIds.has(entry.feature.properties.buildingEntityId)) {
      return `${entry.key}: its entrance names a building that is not in ${buildingsFile}`;
    }
  }
  const baseByKey = new Map(baseEntries.map(entry => [entry.key, entry]));
  for (const entry of entries) {
    const problem = buildingProblem({...entry, before: baseByKey.get(entry.key)?.feature ?? null}, context);
    if (problem) return `${entry.key}: ${problem}`;
  }
  return null;
}

export function buildingResultProblemForEdits(session, context, edits) {
  if ((context?.bundleVersion ?? 3) < 5) return null;
  if (!edits.some(edit => [buildingsFile, roadsFile].includes(edit.filename))) return null;
  const entries = proposedFileEntries(session, edits, buildingsFile);
  if (entries.length === 0) return null;
  const roadEntries = proposedFileEntries(session, edits, roadsFile);
  let baseEntries;
  try {
    baseEntries = session.baseEntries(buildingsFile);
  } catch {
    baseEntries = entries;
  }
  return buildingResultProblem(entries, baseEntries, roadEntries, context);
}

// Nothing derived from another file is written, and a new entrance is snapped to the building it names.
export function preparedBuilding(feature, context) {
  const properties = {...feature.properties};
  for (const name of derivedFields) delete properties[name];
  if (!isEntrance(feature)) return {...feature, properties};
  const buildings = linkedEntries(context.entriesOf(buildingsFile), properties.buildingEntityId).filter(
    entry => isBuildingTarget(entry.feature)
  );
  const coordinate = feature.geometry?.coordinates;
  if (!isValidPosition(coordinate)) return {...feature, properties};
  let nearest = null;
  for (const building of buildings) {
    const rings = ringsOf(building.feature.geometry);
    if (rings.length === 0) continue;
    const candidate = nearestPointOnOutline(coordinate, rings);
    if (!nearest || candidate.distanceMetres < nearest.distanceMetres) nearest = candidate;
  }
  if (!nearest) return {...feature, properties};
  const {geometry} = feature;
  return {
    ...feature,
    properties,
    geometry: {...geometry, coordinates: roundedCoordinate(nearest.coordinate)}
  };
}

export function buildingCompanionEdits(change, context) {
  if (!change.before || !isBuilding(change.feature)) return [];
  if (JSON.stringify(change.before.geometry) === JSON.stringify(change.feature.geometry)) return [];
  const buildingId = entryEntityId({key: change.key, feature: change.feature});
  const rings = ringsOf(change.feature.geometry);
  if (rings.length === 0) return [];
  const offset = wholeOffset(change.before.geometry, change.feature.geometry);
  return entrancesOfBuilding(buildingId, context.entriesOf(buildingsFile)).flatMap(entry => {
    const before = entry.feature.geometry?.coordinates;
    if (!isValidPosition(before)) return [];
    const after = offset
      ? translateGeometry(entry.feature.geometry, ...offset).coordinates
      : roundedCoordinate(nearestPointOnOutline(before, rings).coordinate);
    if (JSON.stringify(after) === JSON.stringify(before)) return [];
    return [
      {
        filename: buildingsFile,
        key: entry.key,
        after: {...entry.feature, geometry: {...entry.feature.geometry, coordinates: after}}
      }
    ];
  });
}

async function pickBuildingId(edit) {
  const picked = await edit.context.pick(
    buildingsFile,
    'Pick the building this entrance belongs to'
  );
  if (!picked || !edit.isOpen()) return null;
  const found = edit.context.entriesOf(buildingsFile).find(entry => entry.key === picked.key) ?? picked;
  return found?.feature && isBuildingTarget(found.feature) ? entryEntityId(found) : null;
}

function buildingSections(feature) {
  if (isEntrance(feature)) {
    return [
      {title: '', fields: ['kind', 'entrance', 'ref', 'buildingEntityId']},
      {title: 'Address', fields: ['addr:streetEntityId', 'addr:housenumber', 'level', 'labelBearing']},
      {title: 'Access', fields: ['door', 'opens_onto', 'wheelchair'], isCollapsed: true}
    ];
  }
  return [
    {title: '', fields: ['kind', 'building', 'name', 'name:en', 'visibilityOverride', 'labelBearing']},
    {title: 'Address', fields: ['addr:streetEntityId', 'addr:housenumber', 'nohousenumber', 'level']},
    {
      title: 'Business',
      fields: [
        'poiKind', 'iconPoint', 'name:sr-Latn', 'phone', 'website', 'email', 'opening_hours', 'cuisine', 'wikidata',
        'wikipedia'
      ],
      isCollapsed: feature.properties.poiKind === undefined
    },
    {
      title: 'Construction',
      fields: ['building:levels', 'building:material', 'start_date', 'roof:levels', 'energy_class'],
      isCollapsed: true
    }
  ];
}

function buildingTools(feature, edit) {
  const current = edit?.typedFeature?.() ?? feature;
  if (isEntrance(current)) {
    return [
      {
        label: current.properties.buildingEntityId ? 'Change its building' : 'Pick its building',
        run: async () => {
          const buildingId = await pickBuildingId(edit);
          if (buildingId) edit.setProperties({buildingEntityId: buildingId});
        }
      }
    ];
  }
  return isBuilding(current)
    ? storedPositionTools(current, edit, {
      fields: ['labelPoint', 'iconPoint'],
      labels: positionWords,
      allowAbsent: ['labelPoint', 'iconPoint']
    })
    : [];
}

function renderEntrances(container, {feature, context}) {
  if (!isBuilding(feature)) return;
  const id = feature.properties.entityId;
  const entrances = id === undefined
    ? []
    : entrancesOfBuilding(id, context.entriesOf(buildingsFile));
  const text = entrances.length > 0
    ? `Entrances on this building: ${entrances.map(entranceName).join(', ')}. Move the outline and they follow it.`
    : 'No entrances on this building yet.';
  const note = createElementWithText('p', text);
  note.className = 'hint';
  container.append(note);
}

function buildingTitle(feature, context) {
  const streetId = feature.properties['addr:streetEntityId'];
  const roads = context?.entriesOf?.(roadsFile) ?? [];
  const street = streetId ? linkedEntry(roads, streetId) : null;
  const address = [street?.feature.properties.name, feature.properties['addr:housenumber']].filter(Boolean).join(' ');
  if (address) return address;
  if (feature.properties.name) return feature.properties.name;
  return isEntrance(feature) ? `Entrance ${feature.properties.ref ?? ''}`.trim() : 'Building';
}

function buildingDeletion(entry, context) {
  if (!isBuilding(entry.feature)) return {message: 'Delete this entrance?', edits: []};
  const id = entryEntityId(entry);
  const entries = context.entriesOf(buildingsFile);
  const anotherPartRemains = entries.some(other => other.key !== entry.key && entryEntityId(other) === id);
  if (anotherPartRemains) return {message: 'Delete this building part?', edits: []};
  const entrances = entrancesOfBuilding(id, entries);
  if (entrances.length > 0) {
    return {
      problem: `This building still has ${entrances.length} entrance${entrances.length === 1 ? '' : 's'}: ` +
        `${entrances.map(entranceName).join(', ')}. Delete or move them first.`
    };
  }
  return {message: 'Delete this building?', edits: []};
}

function snappedEntrancePoint(event, context, feature) {
  if (!isEntrance(feature)) return null;
  const building = linkedEntry(context.entriesOf(buildingsFile), feature.properties.buildingEntityId);
  const rings = building && isBuildingTarget(building.feature) ? ringsOf(building.feature.geometry) : [];
  if (rings.length === 0) return null;
  return roundedCoordinate(nearestPointOnOutline(event.lngLat.toArray(), rings).coordinate);
}

export const version5BuildingBehaviors = {
  [buildingsFile]: {
    ...defaultBehavior(buildingsFile, null, 5),
    kind: ({properties}) => (isEntrance({properties}) ? 'Entrance' : 'Building'),
    title: buildingTitle,
    sections: buildingSections,
    controls: edit => ({
      labelPoint: positionFieldControl('labelPoint', edit, {
        prompt: positionWords.labelPoint.prompt
      }),
      iconPoint: positionFieldControl('iconPoint', edit, {
        prompt: positionWords.iconPoint.prompt
      }),
      buildingEntityId: value =>
        linkFieldControl({
          field: 'buildingEntityId',
          openPicker: mapLinkPicker({
            context: edit.context,
            filename: buildingsFile,
            prompt: 'Pick the building this entrance belongs to',
            field: 'buildingEntityId',
            label: 'a building',
            pattern: storedIdPattern(edit.context, 'buildingEntityId'),
            allowed: isBuildingTarget,
            showProblem: edit.showProblem
          })
        })(value),
      'addr:streetEntityId': value =>
        linkFieldControl({
          field: 'addr:streetEntityId',
          openPicker: (_current, onChosen) => chooseStreet(edit.context.entriesOf(roadsFile), onChosen)
        })(value)
    }),
    tools: buildingTools,
    prepared: preparedBuilding,
    problem: buildingProblem,
    resultProblem: (edits, context) => buildingResultProblemForEdits(context.session, context, edits),
    companionEdits: buildingCompanionEdits,
    deletion: buildingDeletion,
    snappedPoint: snappedEntrancePoint,
    renderExtras: renderEntrances,
    previewFeatures: (published, features) => buildingPreviewFeatures(published, features),
    storedPositions: entries => storedPositionFeatures(entries, ['labelPoint', 'iconPoint'])
  }
};
