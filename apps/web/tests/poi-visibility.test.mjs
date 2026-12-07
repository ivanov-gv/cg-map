import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildPlaceMarkers, normalizePlaces, parseVisibilityConfig, placeBands, placeLayers} from '@ivanov-gv/map-core';

const readContract = name => JSON.parse(readFileSync(new URL(import.meta.resolve(`@ivanov-gv/map-contracts/${name}`))));
const levels = parseVisibilityConfig(readContract('place-visibility.json'));
const place = (id, visibilityLevel, coordinates = [19.26, 42.44]) => ({
  type: 'Feature',
  geometry: {type: 'Point', coordinates},
  properties: {entityId: id, name: id, category: 'shops', visibilityOverride: visibilityLevel}
});

test('the pinned contract gives every visibility level its published threshold', () => {
  assert.deepEqual(
    levels.levels.map(level => levels.thresholds.get(level)),
    [12, 14, 15, 16, 17]
  );
  assert.equal(levels.fallback, 5);
});

test('a present but invalid override fails instead of becoming a high-priority place', () => {
  const invalidOverride = {...place('bad', 5), properties: {...place('bad', 5).properties, visibilityOverride: 0}};
  assert.throws(() => normalizePlaces([invalidOverride], levels), /invalid visibilityOverride 0/);
  assert.throws(() => parseVisibilityConfig({...readContract('place-visibility.json'), version: 2}), /unsupported/);
});

test('each level keeps its own threshold and ignores label collisions', () => {
  const directory = normalizePlaces(
    levels.levels.map(level => place(`l${level}`, level, [19.26 + level / 10000, 42.44])),
    levels
  );
  const icons = placeLayers(placeBands(directory, levels), levels).icons;
  assert.deepEqual(
    icons.map(layer => layer.minzoom),
    [...levels.levels].reverse().map(level => levels.thresholds.get(level))
  );
  assert.ok(icons.every(layer => layer.layout['icon-allow-overlap'] && layer.layout['icon-ignore-placement']));
});

test('an override admits only its own place in the earlier band', () => {
  const coordinates = [19.26, 42.44];
  const places = [
    place('late', 5, coordinates),
    place('stays', 5, coordinates),
    place('early', 2, coordinates),
    place('middle', 3, coordinates)
  ];
  const markerKeys = new Map(places.map(feature => [feature.properties.entityId, feature.properties.entityId]));
  const directory = normalizePlaces(
    places,
    levels
  );
  const promoted = directory.map(feature =>
    feature.properties.entityId === 'late'
      ? {...feature, properties: {...feature.properties, visibilityOverride: 3}}
      : feature
  );
  const promotedDirectory = normalizePlaces(promoted, levels);
  const bands = placeBands(promotedDirectory, levels);
  assert.ok(bands.some(band => band.start === 3 && band.end === 5));
  const markers = buildPlaceMarkers(promotedDirectory, markerKeys);
  assert.deepEqual(markers.find(marker => marker.properties.start === 2).properties.activeIds, ['early']);
});
