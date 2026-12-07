// Towns, and borders that are shared: both sides of a border change at once.
import {createElementWithText} from '../../shared/dom.js';
import {formatArea, geometryAreaSquareMetres} from '../../geometry/geometry-measures.js';
import {areaFacts} from '../green/layer-green.js';
import {isInside} from '../../geometry/interior-point.js';
import {changedStretch, crossesItself, followingEdits} from '../../geometry/shared-shapes.js';

const settlementsFile = 'settlements.geojson';
const administrativeFile = 'administrative.geojson';
const areasFile = 'settlement-areas.geojson';
const bordersFile = 'border-edges.geojson';
const municipalitiesFile = 'municipalities.geojson';
const neighboursFile = 'context-countries.geojson';
const landFile = 'land.geojson';
const squareMetresPerSquareKilometre = 1e6;
// Municipalities are built from the very points of their borders.
const municipalityToleranceMetres = 1;
// The country outline was simplified apart from the border.
const countryToleranceMetres = 60;
const seaSide = 'sea';

const hasFile = (context, filename) => context?.hasFile?.(filename) ?? true;
const areaFileOf = context => (hasFile(context, areasFile) ? areasFile : settlementsFile);
const isSettlementArea = feature => feature.properties.kind === 'settlement-area';
const isPosition = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);

const polygonsOf = ({type, coordinates}) => (type === 'Polygon' ? [coordinates] : coordinates);

function municipalityAt(coordinate, context) {
  return context
    .entriesOf(municipalitiesFile)
    .find(({feature}) => polygonsOf(feature.geometry).some(rings => isInside(coordinate, rings)))?.feature;
}

function changedPositions(before, after, changes = []) {
  if (isPosition(before) && isPosition(after)) {
    if (before[0] !== after[0] || before[1] !== after[1]) changes.push({before, after});
    return changes;
  }
  if (!Array.isArray(before) || !Array.isArray(after)) return changes;
  before.forEach((point, index) => changedPositions(point, after[index], changes));
  return changes;
}

function positionsIn(coordinates) {
  return isPosition(coordinates) ? [coordinates] : coordinates.flatMap(positionsIn);
}

function withSharedPositions(coordinates, replacements) {
  if (isPosition(coordinates)) return replacements.get(coordinates.join(',')) ?? coordinates;
  return coordinates.map(point => withSharedPositions(point, replacements));
}

function administrativeFollowers({before, feature}, context) {
  const changes = changedPositions(before.geometry.coordinates, feature.geometry.coordinates);
  if (changes.length === 0) return [];

  const replacements = new Map(changes.map(({before: point, after}) => [point.join(','), after]));
  return context.entriesOf(administrativeFile).flatMap(entry => {
    if (entry.feature.properties.entityId === before.properties.entityId) return [];
    const shared = positionsIn(entry.feature.geometry.coordinates).some(point => replacements.has(point.join(',')));
    if (!shared) return [];
    const geometry = {
      ...entry.feature.geometry,
      coordinates: withSharedPositions(entry.feature.geometry.coordinates, replacements)
    };
    return [{filename: administrativeFile, key: entry.key, after: {...entry.feature, geometry}}];
  });
}

// The rank of every type of settlement, as the data pipeline derives it. Only its capital is above that.
const rankOfPlace = place => (['city', 'town'].includes(place) ? place : 'village');

function withTypeAndRank(properties) {
  const placeOfRank = properties.rank === 'capital' ? 'city' : properties.rank;
  const place = properties.place ?? placeOfRank;
  return {...properties, place, rank: properties.rank ?? rankOfPlace(place)};
}

const settlementId = ({key, feature}) => feature.properties.entityId ?? key;

function areaOf(entry, context) {
  const id = settlementId(entry);
  return context.entriesOf(areaFileOf(context)).find(({feature}) =>
    isSettlementArea(feature) && feature.properties.settlementEntityId === id
  );
}

function button(label, run) {
  const element = createElementWithText('button', label);
  element.type = 'button';
  element.onclick = run;
  return element;
}

// From a settlement to its area and back, with no edit lost on the way.
function goTo(edit, run) {
  if (edit.hasUnappliedEdit()) edit.showProblem('Apply or Cancel this edit first.');
  else run();
}

function drawArea(edit) {
  const {name, 'name:en': englishName} = edit.feature.properties;
  const names = englishName === undefined ? {name} : {name, 'name:en': englishName};
  edit.context.startNew({
    label: `Area of ${name}`,
    filename: areaFileOf(edit.context),
    shape: 'Polygon',
    properties: {kind: 'settlement-area', ...names, settlementEntityId: settlementId(edit)}
  });
}

function renderSettlementExtras(container, edit) {
  const {context, isNew} = edit;
  const filename = areaFileOf(context);
  // An older bundle has no areas.
  if (isNew || context.isPhone() || !context.rules.layers[filename]) return;
  const area = areaOf(edit, context);
  const run = area ? () => context.select(area) : () => drawArea(edit);
  container.append(button(area ? 'Open its area' : 'Draw its area', () => goTo(edit, run)));
}

function renderAreaExtras(container, edit) {
  const {feature, context} = edit;
  const {settlementEntityId} = feature.properties;
  const settlement = settlementEntityId && context.findEntity(settlementsFile, settlementEntityId);
  if (settlement) {
    const name = settlement.feature.properties.name;
    container.append(button(`Open ${name}`, () => goTo(edit, () => context.select(settlement))));
    return;
  }
  const note = createElementWithText('p', 'No settlement on the map belongs to this area.');
  note.className = 'hint';
  container.append(note);
}

// The area of a settlement goes with it.
function settlementDeletion(entry, context) {
  const area = areaOf(entry, context);
  if (!area) return {message: '', edits: []};
  return {message: 'Its area goes with it.', edits: [{filename: area.filename, key: area.key, after: null}]};
}

// A town says which municipality it is in, wherever it is put.
function placedSettlement(feature, context, {key}) {
  if (!hasFile(context, municipalitiesFile)) return feature;
  const before = context.session.workingFeature(settlementsFile, key);
  const isMoved = JSON.stringify(before?.geometry) !== JSON.stringify(feature.geometry);
  const properties = withTypeAndRank(feature.properties);
  const municipality = municipalityAt(feature.geometry.coordinates, context)?.properties['ISO3166-2'];
  if (municipality) properties.municipality = municipality;
  // Outside of every municipality, a moved town no longer belongs to the one it came from.
  else if (isMoved) delete properties.municipality;
  return {...feature, properties};
}

function settlementProblem({feature}) {
  return feature.properties.municipality ? null : 'A town must be inside a municipality.';
}

function settlementKind(feature) {
  return isSettlementArea(feature)
    ? 'Settlement area'
    : `Settlement · ${feature.properties.place ?? 'new'}`;
}

function settlementSections(feature, {context}) {
  return isSettlementArea(feature)
    ? [{title: 'Area', fields: ['name', 'name:en']}]
    : [
        {
          title: 'Settlement',
          fields: hasFile(context, municipalitiesFile)
            ? ['name', 'name:en', 'place', 'rank', 'minzoom']
            : ['name', 'name:en', 'place', 'population', 'source']
        }
      ];
}

function prepareSettlement(feature, context, edit) {
  return isSettlementArea(feature) ? feature : placedSettlement(feature, context, edit);
}

function settlementProblemForFeature(edit) {
  return isSettlementArea(edit.feature) || !hasFile(edit.context, municipalitiesFile) ? null : settlementProblem(edit);
}

function renderSettlementFeatureExtras(container, edit) {
  if (isSettlementArea(edit.feature)) renderAreaExtras(container, edit);
  else renderSettlementExtras(container, edit);
}

function deleteSettlementFeature(entry, context) {
  return isSettlementArea(entry.feature) ? {message: '', edits: []} : settlementDeletion(entry, context);
}

const sidesOf = ({properties}) => [properties.left, properties.right];
export const isCoastBorder = feature => sidesOf(feature).includes(seaSide);
// Municipalities, and the inland water that belongs to none of them.
const isInsideCountry = side => side.startsWith('ME-') || side.startsWith('derived:');
const isCountryBorder = feature => !sidesOf(feature).every(isInsideCountry);

function municipalityOf(side, context) {
  return context.entriesOf(municipalitiesFile).find(({feature}) => feature.properties['ISO3166-2'] === side)?.feature;
}

const sideName = (side, context) => municipalityOf(side, context)?.properties.name ?? side;

// Where borders meet, more than two municipalities share the point, so the ends of a border stay.
function borderWithFixedEnds(geometry, {feature, previousGeometry}) {
  if (isCoastBorder(feature)) return previousGeometry;
  const coordinates = [...geometry.coordinates];
  coordinates[0] = previousGeometry.coordinates[0];
  coordinates[coordinates.length - 1] = previousGeometry.coordinates.at(-1);
  return {...geometry, coordinates};
}

// Both municipalities follow, and the country where the border is its own.
function borderFollowers({feature, before}, context) {
  const stretch = changedStretch(before.geometry.coordinates, feature.geometry.coordinates);
  if (!stretch) return [];
  const municipalities = followingEdits(context.entriesOf(municipalitiesFile), stretch, municipalityToleranceMetres);
  if (!isCountryBorder(feature)) return municipalities;
  const country = context.entriesOf(landFile).filter(entry => entry.feature.properties.kind === 'country');
  return [...municipalities, ...followingEdits(country, stretch, countryToleranceMetres)];
}

// A border whose neighbours cannot follow would leave a gap, so it is refused rather than recorded alone.
function borderProblem(edit, context) {
  const {feature, before} = edit;
  const isMoved = JSON.stringify(before.geometry) !== JSON.stringify(feature.geometry);
  if (!isMoved) return null;
  if (isCoastBorder(feature)) return 'This border is the coastline. Move it on the Water layer.';
  const followers = borderFollowers(edit, context);
  const followerCount = filename => followers.filter(entry => entry.filename === filename).length;
  const innerSideCount = sidesOf(feature).filter(isInsideCountry).length;
  const isFollowed =
    followerCount(municipalitiesFile) >= innerSideCount &&
    (!isCountryBorder(feature) || followerCount(landFile) > 0);
  if (!isFollowed) return 'The outlines beside this border do not run along it here, so they cannot follow.';
  const isCrossing = [{filename: bordersFile, key: edit.key, after: feature}, ...followers].some(({filename, key, after}) =>
    crossesItself(context.session.workingFeature(filename, key).geometry, after.geometry)
  );
  return isCrossing ? 'This border, or an outline that follows it, would cross itself here.' : null;
}

function areaText(geometry) {
  const area = geometryAreaSquareMetres(geometry);
  const isLarge = area >= squareMetresPerSquareKilometre;
  return isLarge ? `${Math.round(area / squareMetresPerSquareKilometre)} km²` : formatArea(area);
}

function renderBorderExtras(container, {feature, context}) {
  const note = isCoastBorder(feature)
    ? 'Here the border is the coastline. Move it on the Water layer.'
    : 'A border is shared. Moving it changes both sides at once, so there is never a gap or an overlap.';
  const hint = createElementWithText('p', note);
  hint.className = 'hint';
  const sides = sidesOf(feature).map(side => {
    const municipality = municipalityOf(side, context);
    const area = municipality ? ` · ${areaText(municipality.geometry)}` : '';
    return createElementWithText('p', `${sideName(side, context)}${area}`);
  });
  container.append(...sides, hint);
}

// A neighbour's name is on its outline and on the land shape behind it.
function neighbourEdits({feature}, context) {
  const {entityId, name, 'name:en': englishName} = feature.properties;
  const land = context
    .entriesOf(landFile)
    .find(entry => entry.feature.properties.kind === 'context' && entry.feature.properties.entityId === entityId);
  if (!land) return [];
  const properties = {...land.feature.properties, name};
  if (englishName !== undefined) properties['name:en'] = englishName;
  return [{filename: landFile, key: land.key, after: {...land.feature, properties}}];
}

export const settlementBehaviors = {
  [settlementsFile]: {
    kind: settlementKind,
    sections: settlementSections,
    measures: (feature, before) => isSettlementArea(feature) ? areaFacts(feature, before) : [],
    prepared: prepareSettlement,
    problem: settlementProblemForFeature,
    renderExtras: renderSettlementFeatureExtras,
    deletion: deleteSettlementFeature
  },
  [areasFile]: {
    sections: () => [{title: 'Area', fields: ['name', 'name:en']}],
    measures: areaFacts,
    renderExtras: renderAreaExtras
  },
  [administrativeFile]: {
    kind: ({properties}) => `Administrative area · ${properties.kind}`,
    title: ({properties}) => properties.name,
    sections: () => [{title: 'Administrative area', fields: ['name', 'name:en', 'ISO3166-2', 'population']}],
    companionEdits: administrativeFollowers
  },
  [bordersFile]: {
    kind: feature => (isCountryBorder(feature) ? 'Border · country' : 'Border · municipality'),
    title: (feature, context) => sidesOf(feature).map(side => sideName(side, context)).join(' | '),
    sections: () => [],
    limitedGeometry: borderWithFixedEnds,
    problem: borderProblem,
    companionEdits: borderFollowers,
    renderExtras: renderBorderExtras
  },
  [neighboursFile]: {
    sections: () => [{title: 'Neighbour country', fields: ['name', 'name:en']}],
    companionEdits: neighbourEdits
  }
};
