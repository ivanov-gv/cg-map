// What an object is, by its file and its facts. One source file holds several types: buildings.geojson has buildings,
// their entrances and address points. Layers, names and behaviors go by type, because each type is edited in its own way.
import {kindOf, transitFile} from '../../source-data/source-records.js';

const isLine = feature => feature.geometry?.type === 'LineString';

// A stop is a place with this fact, stored once with the other places.
export const busStopHighway = 'bus_stop';

const waterTypeOf = feature => {
  const kind = kindOf(feature);
  if (kind === 'land' || kind === 'sea') return kind;
  return isLine(feature) ? 'waterway' : 'waterArea';
};
const greenTypes = {shade: 'shade', 'protected-area': 'protectedArea'};
const roadTypes = {street: 'street', junction: 'junction', restriction: 'restriction'};

const typeByFile = {
  'administrative.geojson': kindOf,
  'bridges.geojson': () => 'bridge',
  'buildings.geojson': kindOf,
  'canyon-rims.geojson': () => 'canyonRim',
  'green-areas.geojson': feature => greenTypes[kindOf(feature)] ?? 'greenArea',
  'places.geojson': ({properties}) => (properties.highway === busStopHighway ? 'stop' : 'place'),
  'railways.geojson': () => 'railway',
  'relief.geojson': kindOf,
  'roads.geojson': feature => roadTypes[kindOf(feature)] ?? 'road',
  'settlements.geojson': feature => (kindOf(feature) === 'settlement-area' ? 'settlementArea' : 'settlement'),
  'surface.geojson': waterTypeOf,
  [transitFile]: kindOf
};

// A form without a source file, such as a sketch, is its own type.
export const objectTypeOf = (filename, feature) => typeByFile[filename]?.(feature) ?? filename;

const fileByType = {
  municipality: 'administrative.geojson',
  country: 'administrative.geojson',
  bridge: 'bridges.geojson',
  building: 'buildings.geojson',
  entrance: 'buildings.geojson',
  address: 'buildings.geojson',
  canyonRim: 'canyon-rims.geojson',
  greenArea: 'green-areas.geojson',
  shade: 'green-areas.geojson',
  protectedArea: 'green-areas.geojson',
  place: 'places.geojson',
  stop: 'places.geojson',
  railway: 'railways.geojson',
  contour: 'relief.geojson',
  summit: 'relief.geojson',
  road: 'roads.geojson',
  street: 'roads.geojson',
  junction: 'roads.geojson',
  restriction: 'roads.geojson',
  settlement: 'settlements.geojson',
  settlementArea: 'settlements.geojson',
  land: 'surface.geojson',
  sea: 'surface.geojson',
  waterArea: 'surface.geojson',
  waterway: 'surface.geojson',
  line: transitFile,
  direction: transitFile,
  variant: transitFile,
  timingProfile: transitFile
};

export const fileOfType = type => fileByType[type];
