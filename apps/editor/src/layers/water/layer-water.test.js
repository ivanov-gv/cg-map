import test from 'node:test';
import assert from 'node:assert/strict';
import {waterBehaviors} from './layer-water.js';

const origin = [19.25, 42.44];
// About eight metres east and eleven north.
const step = 0.0001;
const at = (east, north) => [origin[0] + east * step, origin[1] + north * step].map(value => Math.round(value * 1e7) / 1e7);
const entry = (filename, key, properties, geometry) => ({
  filename,
  key,
  feature: {type: 'Feature', properties, geometry}
});
const line = (filename, key, points, properties) =>
  entry(filename, key, properties, {type: 'LineString', coordinates: points.map(([east, north]) => at(east, north))});
const ring = corners => [...corners.map(([east, north]) => at(east, north)), at(...corners[0])];
const polygon = (filename, key, corners, properties) =>
  entry(filename, key, properties, {type: 'Polygon', coordinates: [ring(corners)]});

const beforeCoast = line('water.geojson', 'coast', [[-3, 0], [0, 0], [3, 0]], {kind: 'coastline'});
const afterCoast = line('water.geojson', 'coast', [[-3, 0], [0.5, 0], [3, 0]], {kind: 'coastline'});
const followers = [
  entry('water.geojson', 'derived:ocean', {kind: 'ocean'}, {
    type: 'MultiPolygon',
    coordinates: [[ring([[-3, -2], [3, -2], [3, -5], [-3, -5]])]]
  }),
  polygon('land.geojson', 'relation/1', [[-3, 0], [3, 0], [3, 5], [-3, 5]], {kind: 'country'}),
  line('border-edges.geojson', 'derived:edge-2', [[-3, 0], [3, 0]], {kind: 'border', left: 'sea', right: 'ME-01'}),
  polygon('municipalities.geojson', 'relation/90', [[-3, 0], [3, 0], [3, 5], [-3, 5]], {kind: 'municipality'})
];

test('the sea, country, sea border and municipality all follow a moved coastline', () => {
  const context = {
    entriesOf: filename => [beforeCoast, ...followers].filter(candidate => candidate.filename === filename)
  };
  const edits = waterBehaviors['water.geojson'].companionEdits(
    {key: 'coast', feature: afterCoast.feature, before: beforeCoast.feature, origins: [0, 1, 2]},
    context
  );
  const movedPoint = JSON.stringify(at(0.5, 0));
  for (const [filename, key] of [
    ['water.geojson', 'derived:ocean'],
    ['land.geojson', 'relation/1'],
    ['border-edges.geojson', 'derived:edge-2'],
    ['municipalities.geojson', 'relation/90']
  ]) {
    const edit = edits.find(edit => edit.filename === filename && edit.key === key);
    assert.ok(edit, `${filename} ${key} should follow`);
    assert.ok(JSON.stringify(edit.after.geometry.coordinates).includes(movedPoint), `${filename} ${key} keeps the old point`);
  }
});
