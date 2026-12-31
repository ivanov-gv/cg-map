// Which bridge a road or a track is on. The road and the track say so; the bridge only has the shape of its deck.
import {createElementWithText} from '../../shared/dom.js';
import {formatLength, nearestPointOnOutline} from '../../geometry/geometry-measures.js';
import {pointOf} from '../../geometry/interior-point.js';
import {middleOfRoad} from './road-shapes.js';

const linkedFiles = ['roads.geojson', 'railways.geojson'];
const shownBridgeCount = 8;

// The roads and tracks on a bridge, as entries.
export const objectsOnBridge = ({properties}, {entriesOf}) =>
  linkedFiles.flatMap(filename =>
    entriesOf(filename).filter(({feature}) => feature.properties.bridgeEntityId === properties.entityId)
  );

const placeOf = feature => (feature.geometry?.type === 'LineString' ? middleOfRoad(feature) : pointOf(feature.geometry));

const bridgeText = ({name, distanceMetres}) => `${name || 'Bridge without a name'} · ${formatLength(distanceMetres)}`;

// [{entityId, name, distanceMetres}] of all bridges, nearest first.
export function bridgesNear(coordinate, {entriesOfType}) {
  return entriesOfType('bridge')
    .map(({feature: {properties, geometry}}) => ({
      entityId: properties.entityId,
      name: properties.name,
      distanceMetres: nearestPointOnOutline(coordinate, geometry.coordinates).distanceMetres
    }))
    .sort((first, second) => first.distanceMetres - second.distanceMetres);
}

function bridgeOption(value, text) {
  const option = createElementWithText('option', text);
  option.value = value;
  return option;
}

// The bridges close to an object, to say which one it is on.
export function bridgeControl({feature, context}) {
  return value => {
    const position = placeOf(feature);
    const bridges = position ? bridgesNear(position, context) : [];
    const shown = bridges.filter(({entityId}, index) => index < shownBridgeCount || entityId === value);
    const select = document.createElement('select');
    select.name = 'bridgeEntityId';
    select.append(
      bridgeOption('', 'On no bridge outline'),
      ...shown.map(bridge => bridgeOption(bridge.entityId, bridgeText(bridge)))
    );
    select.value = value ?? '';
    return select;
  };
}
