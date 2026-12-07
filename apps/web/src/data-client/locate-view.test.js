import test from 'node:test';
import assert from 'node:assert/strict';
import {pinnedLocateView} from '../../tests/pinned-locate-view.mjs';
import {buildLocateView} from '../../tools/data-client/locate-view.mjs';

const feature = (properties, geometry = null) => ({type: 'Feature', properties, geometry});
const collection = (...features) => ({type: 'FeatureCollection', features});
const square = (longitude, latitude) => [[
  [longitude, latitude],
  [longitude + 2, latitude],
  [longitude + 2, latitude + 2],
  [longitude, latitude + 2],
  [longitude, latitude]
]];

function documents() {
  return new Map([
    ['administrative.geojson', collection(feature({entityId: 'region/1', name: 'Region'}, {type: 'Polygon', coordinates: square(40, 40)}))],
    ['buildings.geojson', collection(
      feature({entityId: 'building/1', kind: 'building', 'addr:housenumber': '12', labelPoint: [2, 2]}),
      feature({entityId: 'building/2', kind: 'building', labelPoint: [4, 4]}),
      feature({entityId: 'address/1', kind: 'address'}, {type: 'Point', coordinates: [3, 3]})
    )],
    ['green-areas.geojson', collection(feature(
      {entityId: 'park/1', name: 'Park'},
      {
        type: 'Polygon',
        coordinates: [square(10, 10)[0], [
          [11, 11], [13, 11], [13, 13], [11, 13], [11, 11]
        ]]
      }
    ))],
    ['places.geojson', collection(feature(
      {entityId: 'place/1', iconPoint: [1, 1]},
      {type: 'Point', coordinates: [0, 0]}
    ))],
    ['map-catalog.json', {entities: [{entityId: 'place/1', kind: 'place', iconPoint: [1, 1]}]}],
    ['roads.geojson', collection(
      feature({entityId: 'street/1', kind: 'street', name: 'Long Road'}),
      feature({streetEntityId: 'street/1'}, {type: 'LineString', coordinates: [[0, 0], [1, 0]]}),
      feature({streetEntityId: 'street/1'}, {type: 'LineString', coordinates: [[2, 0], [2, 4]]})
    )],
    ['settlements.geojson', collection(feature({entityId: 'town/1', name: 'Town'}, {type: 'Polygon', coordinates: square(30, 30)}))],
    ['surface.geojson', collection(
      feature({entityId: 'lake/1', name: 'Lake', kind: 'lake'}, {type: 'Polygon', coordinates: square(20, 20)}),
      feature({entityId: 'industrial/1', name: 'Factory', kind: 'industrial'}, {type: 'Polygon', coordinates: square(25, 25)})
    )]
  ]);
}

function isPointOnLine([longitude, latitude], line) {
  for (let index = 1; index < line.length; index += 1) {
    const [firstLongitude, firstLatitude] = line[index - 1];
    const [secondLongitude, secondLatitude] = line[index];
    const crossProduct =
      (longitude - firstLongitude) * (secondLatitude - firstLatitude) -
      (latitude - firstLatitude) * (secondLongitude - firstLongitude);
    const withinSegment =
      longitude >= Math.min(firstLongitude, secondLongitude) &&
      longitude <= Math.max(firstLongitude, secondLongitude) &&
      latitude >= Math.min(firstLatitude, secondLatitude) &&
      latitude <= Math.max(firstLatitude, secondLatitude);
    if (Math.abs(crossProduct) < 1e-10 && withinSegment) return true;
  }
  return false;
}

function isInsideRing([longitude, latitude], ring) {
  let isInside = false;
  for (let index = 0, previousIndex = ring.length - 1; index < ring.length; previousIndex = index, index += 1) {
    const [currentLongitude, currentLatitude] = ring[index];
    const [previousLongitude, previousLatitude] = ring[previousIndex];
    const crossesLatitude = (currentLatitude > latitude) !== (previousLatitude > latitude);
    const crossingLongitude =
      ((previousLongitude - currentLongitude) * (latitude - currentLatitude)) /
        (previousLatitude - currentLatitude) +
      currentLongitude;
    if (crossesLatitude && longitude < crossingLongitude) isInside = !isInside;
  }
  return isInside;
}

function isInsideGeometry([longitude, latitude], geometry) {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  return polygons.some(rings => isInsideRing([longitude, latitude], rings[0]) &&
    !rings.slice(1).some(ring => isInsideRing([longitude, latitude], ring)));
}

test('locate view keeps canonical points, street owner bounds and searchable area positions', () => {
  const view = buildLocateView(documents());

  assert.equal(view.version, 1);
  assert.deepEqual(view.entities['place/1'], {point: [1, 1]});
  assert.deepEqual(view.entities['building/1'], {point: [2, 2]});
  assert.equal(view.entities['building/2'], undefined);
  assert.deepEqual(view.entities['address/1'], {point: [3, 3]});
  assert.deepEqual(view.entities['street/1'], {
    point: [2, 2],
    bounds: [[0, 0], [2, 4]]
  });
  assert.deepEqual(view.entities['lake/1'].bounds, [[20, 20], [22, 22]]);
  assert.deepEqual(view.entities['town/1'].bounds, [[30, 30], [32, 32]]);
  assert.deepEqual(view.entities['region/1'].bounds, [[40, 40], [42, 42]]);
  for (const entityId of ['lake/1', 'town/1', 'region/1']) {
    const [longitude, latitude] = view.entities[entityId].point;
    const [southwest, northeast] = view.entities[entityId].bounds;
    assert.ok(longitude > southwest[0] && longitude < northeast[0]);
    assert.ok(latitude > southwest[1] && latitude < northeast[1]);
  }
  assert.equal(view.entities['industrial/1'], undefined);

  const parkPoint = view.entities['park/1'].point;
  assert.ok(parkPoint[0] >= 10 && parkPoint[0] <= 12);
  assert.ok(parkPoint[1] >= 10 && parkPoint[1] <= 12);
  assert.ok(parkPoint[0] < 11 || parkPoint[0] > 13 || parkPoint[1] < 11 || parkPoint[1] > 13);
});

test('locate view uses the pinned place, addressed building, street and lake sources', () => {
  const {documentsByName, view} = pinnedLocateView();
  const place = documentsByName.get('places.geojson').features.find(feature =>
    feature.properties.entityId === 'node/308967902'
  );
  const catalogPlace = documentsByName.get('map-catalog.json').entities.find(entity =>
    entity.entityId === place.properties.entityId
  );
  const building = documentsByName.get('buildings.geojson').features.find(feature =>
    feature.properties.entityId === 'way/1024226640' && feature.properties.kind === 'building'
  );
  const lake = documentsByName.get('surface.geojson').features.find(feature =>
    feature.properties.entityId === 'relation/12851982'
  );
  const streetEntityId = 'local:b0c1248d-9321-5486-880c-27621af418d3';
  const roadParts = documentsByName.get('roads.geojson').features.filter(feature =>
    feature.properties.streetEntityId === streetEntityId
  );
  const streetLocation = view.entities[streetEntityId];

  assert.ok(catalogPlace.iconPoint);
  assert.deepEqual(view.entities[place.properties.entityId].point, catalogPlace.iconPoint);
  assert.ok(building.properties['addr:housenumber']);
  assert.deepEqual(view.entities[building.properties.entityId].point, building.properties.labelPoint);
  assert.ok(lake);
  assert.ok(view.entities[lake.properties.entityId].bounds);
  assert.ok(isInsideGeometry(view.entities[lake.properties.entityId].point, lake.geometry));
  assert.ok(roadParts.length);
  assert.ok(roadParts.some(feature =>
    (feature.geometry.type === 'LineString' ? [feature.geometry.coordinates] : feature.geometry.coordinates)
      .some(line => isPointOnLine(streetLocation.point, line))
  ));
  assert.ok(streetLocation.bounds);
});