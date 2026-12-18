import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const dataDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDirectory = path.join(dataDirectory, 'sources');
const canonicalFilenames = [
  'administrative.geojson', 'bridges.geojson', 'buildings.geojson', 'canyon-rims.geojson',
  'green-areas.geojson', 'places.geojson', 'railways.geojson', 'relief.geojson', 'roads.geojson',
  'settlements.geojson', 'surface.geojson', 'transit-routes.json', 'transport-stops.geojson'
];

test('reviewed sources contain every canonical map document', () => {
  const sourceFilenames = new Set(fs.readdirSync(sourceDirectory));
  for (const filename of canonicalFilenames) {
    assert.ok(sourceFilenames.has(filename), `missing canonical source ${filename}`);
  }
  const release = JSON.parse(fs.readFileSync(path.join(dataDirectory, 'artifacts/release.json')));
  assert.deepEqual(Object.keys(release.source.canonicalDocumentHashes).sort(), [...canonicalFilenames].sort());
});

test('canonical transit line colours are legible and distinct at shared stops', () => {
  const transitRoutes = JSON.parse(fs.readFileSync(path.join(sourceDirectory, 'transit-routes.json'), 'utf8'));
  const lineById = new Map(transitRoutes.lines.map(line => [line.entityId, line]));
  const lineByDirectionId = new Map(transitRoutes.directions.map(direction => [
    direction.entityId,
    lineById.get(direction.lineEntityId)
  ]));
  const lineIdsByStop = new Map();

  for (const line of transitRoutes.lines) {
    assert.match(line.colour ?? '', /^#[0-9a-f]{6}$/, `line ${line.entityId} needs a lowercase #rrggbb colour`);
    const colourHex = line.colour.slice(1);
    const srgbChannels = [0, 2, 4].map(offset => Number.parseInt(colourHex.slice(offset, offset + 2), 16) / 255);
    const linearChannels = srgbChannels.map(channel => channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4
    );
    const [red, green, blue] = linearChannels;
    const relativeLuminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    const contrastRatio = 1.05 / (relativeLuminance + 0.05);
    assert.ok(contrastRatio >= 4.5, `line ${line.entityId} colour ${line.colour} has contrast ${contrastRatio}:1 against white`);
  }

  for (const variant of transitRoutes.variants) {
    const line = lineByDirectionId.get(variant.directionEntityId);
    assert.ok(line, `variant ${variant.entityId} must resolve to a route line`);
    for (const stopId of new Set(variant.stops.filter(stop => typeof stop === 'string'))) {
      const lineIdsAtStop = lineIdsByStop.get(stopId) ?? new Set();
      lineIdsAtStop.add(line.entityId);
      lineIdsByStop.set(stopId, lineIdsAtStop);
    }
  }

  // Pairwise checks stay small: there are only 44 lines and at most 16 lines currently meet at one stop.
  for (const [stopId, lineIds] of lineIdsByStop) {
    const lineIdsAtStop = [...lineIds];
    for (let firstIndex = 0; firstIndex < lineIdsAtStop.length; firstIndex += 1) {
      const firstLine = lineById.get(lineIdsAtStop[firstIndex]);
      for (let secondIndex = firstIndex + 1; secondIndex < lineIdsAtStop.length; secondIndex += 1) {
        const secondLine = lineById.get(lineIdsAtStop[secondIndex]);
        assert.notEqual(firstLine.colour, secondLine.colour,
          `lines ${firstLine.entityId} and ${secondLine.entityId} share stop ${stopId} and colour ${firstLine.colour}`);
      }
    }
  }
});
