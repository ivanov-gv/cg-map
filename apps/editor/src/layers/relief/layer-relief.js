// Contour lines that never cross, summits higher than the lines around them, and the edges of canyons.
import {roundedCoordinate} from '../../geometry/geometry-editing.js';
import {formatLength, lineLengthMetres} from '../../geometry/geometry-measures.js';
import {createElementWithText} from '../../shared/dom.js';
import {withFacts} from '../buildings/facts.js';
import {isSameShape} from '../buildings/moved-shapes.js';
import {isSamePoint} from '../roads/road-shapes.js';
import {riverControls} from '../water/river-links.js';
import {
  crossesContours,
  crossesItself,
  highestContourAround,
  isClosedLine,
  keptClosed,
  surrounds,
  withHigherGroundOnLeft
} from './contour-rules.js';

const reliefFile = 'relief.geojson';
const positionTimeoutMilliseconds = 15000;
const smallestDragFraction = 1 / 256;
const crossingMessage = 'Contour lines never cross.';

// Lines need a big screen; their fields do not.
const isDesk = context => !context.isPhone();

const contoursOf = context => context.entriesOfType('contour');
const summitsOf = context => context.entriesOfType('summit');

const otherContourLines = (key, context) =>
  contoursOf(context)
    .filter(entry => entry.key !== key)
    .map(({feature}) => feature.geometry.coordinates);

// A line part of the way from where it was to where it was dragged.
function lineBetween(previousLine, line, fraction) {
  return previousLine.map((point, index) =>
    roundedCoordinate([0, 1].map(axis => point[axis] + (line[index][axis] - point[axis]) * fraction))
  );
}

// How far towards a place a line can go before it meets another: the fraction is halved until it is close enough.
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

// A dragged point stops at the next line instead of passing it, however fast it was dragged.
function limitedContour(geometry, {key, previousGeometry}, context) {
  const previousLine = previousGeometry.coordinates;
  const line = keptClosed(geometry.coordinates, previousLine);
  const otherLines = otherContourLines(key, context);
  const isCrossing = candidate => crossesContours(candidate, previousLine, otherLines);
  if (!isCrossing(line)) return {...geometry, coordinates: line};
  return {...geometry, coordinates: farthestAllowedLine(previousLine, line, isCrossing)};
}

// Summits that a closed line would pass at or above their own height.
function summitsBelow({geometry, properties}, context) {
  if (!isClosedLine(geometry.coordinates)) return [];
  return summitsOf(context).filter(({feature}) => {
    const {ele} = feature.properties;
    const isBelow = Number.isFinite(ele) && ele <= properties.elevation;
    return isBelow && surrounds(geometry.coordinates, feature.geometry.coordinates);
  });
}

function contourProblem({key, feature, before}, context) {
  const isCrossing = crossesContours(
    feature.geometry.coordinates,
    before?.geometry.coordinates,
    otherContourLines(key, context)
  );
  if (isCrossing) return crossingMessage;
  const knownKeys = new Set(before ? summitsBelow(before, context).map(summit => summit.key) : []);
  const summit = summitsBelow(feature, context).find(entry => !knownKeys.has(entry.key));
  if (!summit) return null;
  const {name, ele} = summit.feature.properties;
  return `${name || 'A summit'} inside this line is ${ele} m, so the line must be lower.`;
}

const withEntry = (entries, {key, feature}) => [...entries.filter(entry => entry.key !== key), {key, feature}];

function preparedContour(feature, context, {key}) {
  const isNew = context.session.workingFeature(reliefFile, key) === null;
  return withHigherGroundOnLeft({key, feature}, withEntry(contoursOf(context), {key, feature}), summitsOf(context), isNew);
}

// Contours around a changed one or around a summit, turned where it now says that the other side of them is higher.
function turnedContours({key, feature, before}, contours, summits) {
  const places = [before, feature]
    .filter(state => state?.geometry)
    .map(({geometry}) => (geometry.type === 'Point' ? geometry.coordinates : geometry.coordinates[0]));
  return contours.flatMap(entry => {
    const line = entry.feature.geometry.coordinates;
    const isAround = entry.key !== key && isClosedLine(line) && places.some(place => surrounds(line, place));
    const turned = isAround ? withHigherGroundOnLeft(entry, contours, summits) : entry.feature;
    return turned === entry.feature ? [] : [{filename: reliefFile, key: entry.key, after: turned}];
  });
}

const contourFollowers = (change, context) =>
  turnedContours(change, withEntry(contoursOf(context), change), summitsOf(context));
const summitFollowers = (change, context) =>
  turnedContours(change, contoursOf(context), withEntry(summitsOf(context), change));

function contourDeletion({key, feature}, context) {
  const contours = contoursOf(context).filter(entry => entry.key !== key);
  return {message: '', edits: turnedContours({key, feature, before: null}, contours, summitsOf(context))};
}

function summitDeletion({key, feature}, context) {
  const summits = summitsOf(context).filter(entry => entry.key !== key);
  return {message: '', edits: turnedContours({key, feature, before: null}, contoursOf(context), summits)};
}

const hasNoHeight = ({properties}) => properties.ele === null || properties.ele === undefined;

function summitProblem({feature, before}, context) {
  const isAsBefore =
    before && before.properties.ele === feature.properties.ele && isSameShape(before.geometry, feature.geometry);
  if (isAsBefore || hasNoHeight(feature)) return null;
  const height = highestContourAround(feature.geometry.coordinates, contoursOf(context));
  if (height === null || feature.properties.ele > height) return null;
  return `A summit here must be higher than ${height} m, the highest contour around it.`;
}

// The importer wants the symbol of a summit exactly on it.
function preparedSummit(feature) {
  const {iconPoint} = feature.properties;
  const {coordinates} = feature.geometry;
  return iconPoint && !isSamePoint(iconPoint, coordinates) ? withFacts(feature, {iconPoint: coordinates}) : feature;
}

// Phone height is only good to about 10 m, so it fills a gap and never replaces a height the map has.
function useOwnHeight(edit) {
  const onPosition = ({coords: {altitude}}) => {
    const isStillWanted = edit.isOpen() && hasNoHeight(edit.typedFeature());
    if (!isStillWanted) return;
    if (altitude === null) edit.showMessage('This device does not know its height.');
    else edit.setProperties({ele: Math.round(altitude)});
  };
  const onError = () => edit.showMessage('The height of this device is not available.');
  navigator.geolocation.getCurrentPosition(onPosition, onError, {
    enableHighAccuracy: true,
    timeout: positionTimeoutMilliseconds
  });
}

function summitTools(feature, edit) {
  if (!edit.context.isPhone() || !hasNoHeight(feature)) return [];
  return [{label: 'Use my height', run: () => useOwnHeight(edit)}];
}

const hint = text => {
  const note = createElementWithText('p', text);
  note.className = 'hint';
  return note;
};

function renderSummitExtras(container, {feature, context}) {
  if (!feature.geometry) return;
  const height = highestContourAround(feature.geometry.coordinates, contoursOf(context));
  const heightText = height === null ? 'No closed contour around it.' : `Must be higher than ${height} m, the contour around it.`;
  container.append(hint(heightText));
  if (!context.isPhone()) return;
  const warning = 'Phone height is ±10 m at best, and some phones count about 40 m higher here.';
  container.append(hint(`${warning} Use it only where the map has none.`));
}

const isRimCrossing = ({feature, before}) => crossesItself(feature.geometry.coordinates, before?.geometry.coordinates);

function rimTools(feature, edit) {
  const swapSides = () => edit.setGeometry({...feature.geometry, coordinates: feature.geometry.coordinates.toReversed()});
  return [{label: 'Swap high and low side', run: swapSides}];
}

const capitalized = text => text.charAt(0).toUpperCase() + text.slice(1);

export const reliefBehaviors = {
  contour: {
    kind: () => 'Contour line',
    title: ({properties}) => (properties.elevation === undefined ? 'Contour line' : `${properties.elevation} m`),
    sections: () => [{title: 'Contour line', fields: ['elevation']}],
    prepared: preparedContour,
    problem: contourProblem,
    companionEdits: contourFollowers,
    deletion: contourDeletion,
    limitedGeometry: limitedContour,
    closesLines: true,
    isReshapable: isDesk
  },
  summit: {
    kind: () => 'Summit',
    title: ({properties}) => properties.name || 'Summit',
    sections: () => [{title: 'Summit', fields: ['name', 'name:en', 'name:sr-Latn', 'ele', 'visibilityOverride']}],
    tools: summitTools,
    prepared: preparedSummit,
    problem: summitProblem,
    companionEdits: summitFollowers,
    deletion: summitDeletion,
    renderExtras: renderSummitExtras
  },
  canyonRim: {
    kind: () => 'Canyon edge',
    title: ({properties: {name, bank}}) => name || (bank ? `${capitalized(bank)} edge of the canyon` : 'Canyon edge'),
    sections: () => [{title: 'Canyon edge', fields: ['height', 'width', 'bank', 'riverEntityId', 'name', 'name:en']}],
    controls: riverControls,
    tools: rimTools,
    problem: change => (isRimCrossing(change) ? 'The edge would cross itself here.' : null),
    renderExtras: container => container.append(hint('The canyon is on the right of the line, seen from its first point.')),
    isReshapable: isDesk,
    measures: feature => {
      const {coordinates} = feature.geometry;
      return coordinates.length > 1 ? [`Length ${formatLength(lineLengthMetres(coordinates))}`] : [];
    }
  }
};
