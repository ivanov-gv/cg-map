// Bus stops: places on a road, on the side someone puts them, with the lines that stop there.
import {createElementWithText} from '../../shared/dom.js';
import {roundedCoordinate} from '../../geometry/geometry-editing.js';
import {coordinateAtOffset, metricOffset, nearestPointOnLine} from '../../geometry/geometry-measures.js';
import {streetName} from '../addresses/street-choices.js';
import {isSameShape} from '../buildings/moved-shapes.js';
import {withFacts} from '../buildings/facts.js';
import {boundsAroundMetres, entriesWithin} from '../roads/road-graph.js';
import {isDrivable} from '../roads/road-paths.js';
import {fewestStops, lineName, servedStops, servicesAt, timedStopsProblem} from '../routes/line-records.js';

const farthestRoadMetres = 60;
// Beside the middle of the road, so that the side can be seen.
const roadsideMetres = 4;
const importedStopId = /^epodgorica:(.+)$/;
const sideNames = ['east', 'north', 'west', 'south'];

function nearestRoad(coordinate, context) {
  const roads = entriesWithin(context.entriesOfType('road'), boundsAroundMetres(coordinate, farthestRoadMetres));
  let nearest = null;
  for (const {feature} of roads.filter(({feature: road}) => isDrivable(road))) {
    const candidate = nearestPointOnLine(coordinate, feature.geometry.coordinates);
    if (!nearest || candidate.distanceMetres < nearest.distanceMetres) nearest = {...candidate, feature};
  }
  return nearest && nearest.distanceMetres <= farthestRoadMetres ? nearest : null;
}

// Which way it is from the road to the stop, as people say it.
function sideOf([east, north]) {
  const quarterTurns = Math.round(Math.atan2(north, east) / (Math.PI / 2));
  return sideNames[(quarterTurns + sideNames.length) % sideNames.length];
}

// Where a stop belongs: beside the nearest road, on the side it was put.
export function roadsidePosition(coordinate, context) {
  const road = nearestRoad(coordinate, context);
  if (!road) return null;
  const {coordinates} = road.feature.geometry;
  const along = metricOffset(coordinates[road.segmentIndex + 1], coordinates[road.segmentIndex]);
  const toStop = metricOffset(coordinate, road.coordinate);
  const isLeft = along[0] * toStop[1] - along[1] * toStop[0] >= 0;
  const length = Math.hypot(...along);
  const leftward = [-along[1] / length, along[0] / length];
  const toRoadside = leftward.map(part => part * (isLeft ? roadsideMetres : -roadsideMetres));
  return {
    coordinate: roundedCoordinate(coordinateAtOffset(toRoadside, road.coordinate)),
    side: sideOf(toRoadside),
    roadName: streetName(road.feature.properties.streetEntityId, context)
  };
}

// No bus passes a stop that is on no road.
function stopProblem({feature, before}, context) {
  const isMoved = !isSameShape(before?.geometry, feature.geometry);
  const isOnRoad = !isMoved || roadsidePosition(feature.geometry.coordinates, context) !== null;
  return isOnRoad ? null : 'A stop must be on a road that can be driven.';
}

export function stopIdText({key, feature}) {
  if (key.startsWith('local:')) return 'none yet, added in the editor';
  const {entityId} = feature.properties;
  const [, importedId] = importedStopId.exec(entityId) ?? [];
  return importedId ? `ePG ${importedId}` : `none, known only as ${entityId}`;
}

function sideText({geometry}, context) {
  const roadside = geometry && roadsidePosition(geometry.coordinates, context);
  if (!roadside) return 'Not on a road';
  return `On the ${roadside.side} side of ${roadside.roadName || 'a road without a name'}`;
}

const serviceText = ({line, direction}) =>
  [line && lineName(line.feature), direction && `to ${direction.feature.properties.headsign}`].filter(Boolean).join(' · ');

function renderStopExtras(container, {key, feature, context}) {
  const services = servicesAt(feature.properties.entityId, context);
  const heading = createElementWithText('h3', `Lines that stop here · ${services.length}`);
  heading.className = 'section-title';
  const note = createElementWithText('p', 'Which lines stop here is edited on Routes.');
  note.className = 'hint';
  container.append(
    createElementWithText('p', sideText(feature, context)),
    createElementWithText('p', `Stop ID · ${stopIdText({key, feature})}`),
    heading,
    ...services.map(service => createElementWithText('p', serviceText(service))),
    note
  );
}

// Why a line cannot do without a stop, or null.
function remainingStopsProblem(service, stops, context) {
  const name = serviceText(service);
  if (servedStops(stops).length < fewestStops) return `${name} would have fewer than two stops. Change the line first.`;
  const problem = timedStopsProblem(service.variant.feature.properties.entityId, stops, context);
  return problem && `${name} ${problem}. Put another stop in its place on Routes first.`;
}

// A stop leaves the lines that stop there. When one of them needs it, the stop stays.
function stopDeletion({feature}, context) {
  const {entityId} = feature.properties;
  const services = servicesAt(entityId, context);
  const changes = services.map(service => {
    const {stops} = service.variant.feature.properties;
    return {service, stops: stops.filter(stop => stop !== entityId)};
  });
  const problems = changes.map(({service, stops}) => remainingStopsProblem(service, stops, context)).filter(Boolean);
  if (problems.length > 0) return {problem: problems.join(' ')};
  const edits = changes.map(({service: {variant}, stops}) => ({
    filename: variant.filename,
    key: variant.key,
    after: withFacts(variant.feature, {stops})
  }));
  const names = services.map(serviceText).join(', ');
  return {message: services.length > 0 ? `It is taken out of ${names}.` : '', edits};
}

export const stopBehaviors = {
  stop: {
    title: ({properties}) => properties.name || 'Stop without a name',
    sections: () => [{title: 'Stop', fields: ['name', 'name:en', 'wheelchair']}],
    snappedPoint: (event, context) => roadsidePosition(event.lngLat.toArray(), context)?.coordinate ?? null,
    limitedGeometry: (geometry, _edit, context) => {
      const roadside = roadsidePosition(geometry.coordinates, context);
      return roadside ? {...geometry, coordinates: roadside.coordinate} : geometry;
    },
    problem: stopProblem,
    renderExtras: renderStopExtras,
    deletion: stopDeletion
  }
};
