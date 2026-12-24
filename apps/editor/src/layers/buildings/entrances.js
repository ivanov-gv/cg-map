// Entrances: on the outline of their building, wherever they are put or dragged.
import {createElementWithText} from '../../shared/dom.js';
import {addressText} from '../addresses/street-choices.js';
import {buildingOf} from './building-belongings.js';
import {withoutContradiction} from './facts.js';
import {isSameShape, wallPoint, withWallCorner} from './moved-shapes.js';

export function nextEntranceNumber(entrances) {
  const numbers = entrances.map(({feature}) => Number(feature.properties.ref)).filter(Number.isInteger);
  return String(Math.max(0, ...numbers) + 1);
}

function pointOnWall(coordinate, entrance, context) {
  const building = buildingOf(entrance, context);
  return building ? wallPoint(coordinate, building.feature.geometry).coordinate : coordinate;
}

// The outline gets a corner where the entrance stands. The one it leaves stays: it may be a real corner.
function wallEdit({feature, before}, context) {
  const building = buildingOf(feature, context);
  if (!building || isSameShape(before?.geometry, feature.geometry)) return [];
  const geometry = withWallCorner(building.feature.geometry, feature.geometry.coordinates);
  return [{filename: building.filename, key: building.key, after: {...building.feature, geometry}}];
}

// The address of a building is stored once, on the building. Only what differs belongs on the entrance.
function renderInheritedAddress(container, {feature, context}) {
  const building = buildingOf(feature, context);
  const address = building && addressText(building.feature.properties, context);
  if (!address || addressText(feature.properties, context)) return;
  const hint = createElementWithText('p', `The building is ${address}. Fill in an address only when this entrance has its own.`);
  hint.className = 'hint';
  container.append(hint);
}

export const entranceBehavior = {
  title: ({properties}) => `Entrance ${properties.ref ?? ''}`.trim(),
  sections: () => [
    {title: 'Entrance', fields: ['entrance', 'ref', 'level', 'opens_onto', 'wheelchair']},
    {title: 'Address', fields: ['addr:streetEntityId', 'addr:housenumber', 'nohousenumber']},
    {title: 'More', fields: ['name', 'door', 'addr:floor', 'addr:flats'], isCollapsed: true}
  ],
  prepared: withoutContradiction,
  renderExtras: renderInheritedAddress,
  snappedPoint: (event, context, entrance) => pointOnWall(event.lngLat.toArray(), entrance, context),
  limitedGeometry: (geometry, {feature}, context) => ({
    ...geometry,
    coordinates: pointOnWall(geometry.coordinates, feature, context)
  }),
  companionEdits: wallEdit
};
