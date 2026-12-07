// One synthetic bundle of co-located POIs for the whole-app pointer journey and the component list tests. Both pick the
// same features, so a replacement cannot pass by testing a different fixture.
import {createHash} from 'node:crypto';
import {collectionOf} from '../../../src/source-data/source-records.js';
import {fixtureBundle} from '../fixture-city.mjs';
import {sourceEntriesOfFixture} from './harness-support.mjs';

export const overlapCentre = [19.259, 42.441];
const outsideCentre = [18.5, 43];

function placesDocument(count) {
  const {files} = fixtureBundle();
  const source = JSON.parse(files.get('places.geojson'));
  const template = source.features[0];
  const place = (index, coordinates, name) => {
    const entityId = `node/${9000 + index}`;
    return {
      ...template,
      id: entityId,
      properties: {...template.properties, entityId, id: entityId, name},
      geometry: {type: 'Point', coordinates}
    };
  };
  const features = Array.from({length: count}, (_unused, index) =>
    place(index, overlapCentre, `Overlap ${index + 1}`)
  );
  features.push(place(count, outsideCentre, 'Outside view'));
  const body = JSON.stringify({...source, features});
  return {body, features, bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex')};
}

// The real app verifies its source bundle, so the intercepted manifest must name the synthetic file exactly.
export async function routeOverlappingPlaces(page, count = 2) {
  const {body, features, bytes, sha256} = placesDocument(count);
  await page.route('**/sources/places.geojson', route => route.fulfill({body, contentType: 'application/json'}));
  await page.route('**/sources/manifest.json', async route => {
    const response = await route.fetch();
    const manifest = await response.json();
    const metadata = manifest.layers.find(layer => layer.filename === 'places.geojson');
    Object.assign(metadata, {bytes, featureCount: features.length, sha256});
    await route.fulfill({json: manifest});
  });
}

// The harness takes source entries directly, with the same synthetic file and matching metadata.
export function overlappingSourceEntries(count = 2) {
  const {body, features, bytes, sha256} = placesDocument(count);
  return sourceEntriesOfFixture().map(([filename, source]) => filename === 'places.geojson'
    ? [
      filename,
      {
        metadata: {...source.metadata, bytes, featureCount: features.length, sha256},
        collection: collectionOf(filename, JSON.parse(body))
      }
    ]
    : [filename, source]
  );
}
