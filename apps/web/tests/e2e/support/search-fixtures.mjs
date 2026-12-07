// A meridian that is a tile boundary at every zoom from 12, so fixtures span tiles at every tested scale.
const TILE_ZOOM_LEVEL = 12;
const TILE_COUNT_AT_ZOOM = 2 ** TILE_ZOOM_LEVEL;
const PODGORICA_LONGITUDE_DEGREES = 19.26;
const TILE_INDEX_AT_PODGORICA = Math.round(
  ((PODGORICA_LONGITUDE_DEGREES + 180) / 360) * TILE_COUNT_AT_ZOOM
);
export const TILE_BOUNDARY_LONGITUDE_DEGREES =
  (TILE_INDEX_AT_PODGORICA * 360) / TILE_COUNT_AT_ZOOM - 180;
export const CENTER_LATITUDE_DEGREES = 42.44;

export const nearbyPlaces = {
  type: 'FeatureCollection',
  features: Array.from({length: 6}, (_, index) => ({
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [19.26 + index * 0.004, 42.44]},
    properties: {
      entityId: 'nearby/' + index,
      name: 'Nearby place ' + index,
      category: index % 2 ? 'food' : 'shops',
      kind: 'shop'
    }
  }))
};

export const nearbySearchPlaces = nearbyPlaces.features.map(feature => ({
  ...feature,
  properties: {...feature.properties, visibilityLevel: 5}
}));

export function createPlaceFeature(
  id,
  visibilityLevel,
  longitudeOffsetDegrees,
  latitudeOffsetDegrees,
  extra = {}
) {
  return {
    type: 'Feature',
    geometry: {
      type: 'Point',
      coordinates: [
        TILE_BOUNDARY_LONGITUDE_DEGREES + longitudeOffsetDegrees,
        CENTER_LATITUDE_DEGREES + latitudeOffsetDegrees
      ]
    },
    properties: {entityId: id, name: `Place ${id}`, category: 'shops', kind: 'shop', visibilityLevel, ...extra}
  };
}

export const featureCollection = features => ({type: 'FeatureCollection', features});

export const queryExceptionPlaces = [
  createPlaceFeature('only-match', 4, 0, 0),
  createPlaceFeature('other', 4, 0.0004, 0)
];

export const categoryThresholdPlaces = [
  createPlaceFeature('cafe-low', 2, 0, 0, {category: 'food', kind: 'cafe'}),
  createPlaceFeature('cafe-high', 5, 0.0004, 0, {category: 'food', kind: 'cafe'}),
  createPlaceFeature('shop', 2, -0.0004, 0)
];

function createNamedPlace(id, name, coordinates, category, kind) {
  return {
    type: 'Feature',
    geometry: {type: 'Point', coordinates},
    properties: {entityId: id, name, category, kind, visibilityLevel: 4}
  };
}

export const alphaSearchPlaces = [
  createNamedPlace('node/101', 'Cafe Alpha', [19.26065, 42.44195], 'food', 'cafe'),
  createNamedPlace('node/102', 'Cafe Beta', [19.26085, 42.44205], 'food', 'cafe'),
  createNamedPlace('node/103', 'Alpha Shop', [19.26095, 42.44208], 'shops', 'shop'),
  createNamedPlace('node/104', 'Alpha Sight', [19.2605, 42.44215], 'sights', 'museum')
];