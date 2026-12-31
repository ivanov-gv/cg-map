// What no single object shows: whether every link still leads somewhere, and whether label and icon points still lie on
// their own area. The layers keep both while they edit, so this reports what an import or an undone step left behind.
import {objectRule} from '../layers/shared/layer-rules.js';
import {objectName, typeLabel} from '../layers/shared/object-names.js';
import {busStopHighway, objectTypeOf} from '../layers/shared/object-types.js';
import {pointInsidePolygon} from '../geometry/geometry-validation.js';
import {kindOf} from '../source-data/source-records.js';

const placesFile = 'places.geojson';
const roleByGeometryType = {
  Point: 'point',
  LineString: 'line',
  Polygon: 'area',
  MultiPolygon: 'area'
};

const nameOf = (filename, feature) => `${typeLabel(objectTypeOf(filename, feature))} ${objectName(feature, filename)}`;

// Which file a property links to, or none. The stops of a route are places, whatever turn points stand between them.
const linkedFile = propertyRule => (propertyRule.type === 'routeStops' ? placesFile : propertyRule.reference);

const linkedIds = value => [value].flat().filter(entry => typeof entry === 'string');

// Every link of one object as {property, propertyRule, filename, entityId}.
function linksOf(feature, fileRule) {
  return Object.entries(objectRule(fileRule, feature).properties)
    .filter(([property, propertyRule]) => linkedFile(propertyRule) && feature.properties[property] !== undefined)
    .flatMap(([property, propertyRule]) =>
      linkedIds(feature.properties[property]).map(entityId => ({
        property,
        propertyRule,
        filename: linkedFile(propertyRule),
        entityId
      }))
    );
}

function isAllowedTarget(feature, {propertyRule}) {
  if (propertyRule.type === 'routeStops') return feature.properties.highway === busStopHighway;
  if (!propertyRule.referenceKinds) return true;
  const role = roleByGeometryType[feature.geometry?.type] ?? 'none';
  return propertyRule.referenceKinds[role]?.includes(kindOf(feature)) ?? false;
}

const isLinkKept = (session, link) =>
  session.entriesOfEntity(link.filename, link.entityId).some(({feature}) => isAllowedTarget(feature, link));

function brokenLinks(session, filename, feature, fileRule) {
  return linksOf(feature, fileRule)
    .filter(link => !isLinkKept(session, link))
    .map(({property, entityId}) => ({
      filename,
      message: `${nameOf(filename, feature)}: ${property} leads to ${entityId}, which is not there.`
    }));
}

// Objects that nobody changed and whose link lost its end, because what it named was deleted or became something else.
function linksLeftBehind(session, rules) {
  const changedIdsByFile = new Map(
    session.changedFiles().map(filename => [
      filename,
      new Set(session.changes(filename).flatMap(({before}) => before?.properties.entityId ?? []))
    ])
  );
  const isAffected = link => changedIdsByFile.get(link.filename)?.has(link.entityId) && !isLinkKept(session, link);
  const linkingFiles = Object.keys(rules.layers).filter(filename => session.hasFile(filename));
  return linkingFiles.flatMap(filename =>
    session
      .workingEntries(filename)
      .filter(({key}) => !session.isChanged(filename, key))
      .flatMap(({feature}) =>
        linksOf(feature, rules.layers[filename])
          .filter(isAffected)
          .map(({entityId}) => ({
            filename,
            message: `${nameOf(filename, feature)} still belongs to ${entityId}, which is not there.`
          }))
      )
  );
}

function isOnArea(point, {type, coordinates}) {
  const polygons = type === 'Polygon' ? [coordinates] : coordinates;
  return polygons.some(rings => pointInsidePolygon(point, rings));
}

const ownPoints = [
  ['labelPoint', 'label'],
  ['iconPoint', 'icon']
];

function strayPoints(filename, feature) {
  if (roleByGeometryType[feature.geometry?.type] !== 'area') return [];
  return ownPoints
    .filter(([name]) => feature.properties[name] && !isOnArea(feature.properties[name], feature.geometry))
    .map(([, label]) => ({filename, message: `${nameOf(filename, feature)}: its ${label} is outside of it.`}));
}

// Everything that would make the importer refuse the changes as a whole, as {filename, message}.
export function crossFileProblems(session, rules) {
  const changedFeatures = session
    .changedFiles()
    .flatMap(filename => session.changes(filename).map(({after}) => ({filename, feature: after})))
    .filter(({feature}) => feature !== null);
  if (session.changeCount() === 0) return [];
  return [
    ...changedFeatures.flatMap(({filename, feature}) => [
      ...brokenLinks(session, filename, feature, rules.layers[filename]),
      ...strayPoints(filename, feature)
    ]),
    ...linksLeftBehind(session, rules)
  ];
}
