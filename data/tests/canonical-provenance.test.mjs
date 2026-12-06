import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const dataDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourcesDirectory = path.join(dataDirectory, 'sources');
const release = JSON.parse(fs.readFileSync(path.join(dataDirectory, 'artifacts/release.json'), 'utf8'));
const provenance = JSON.parse(fs.readFileSync(path.join(sourcesDirectory, 'provenance.json'), 'utf8'));
const sourceDocuments = fs.readdirSync(sourcesDirectory).filter(filename =>
  filename.endsWith('.geojson') || filename === 'transit-routes.json'
);
const memberships = sourceDocuments.flatMap(filename => {
  const document = JSON.parse(fs.readFileSync(path.join(sourcesDirectory, filename), 'utf8'));
  const records = document.features ?? Object.values(document).filter(Array.isArray).flat();
  return records.flatMap(record => (record.properties ?? record).sourceMemberships ?? [])
    .map(record => record.sourceEntityId);
});

test('archive metadata attributes every provenance source represented by canonical documents', () => {
  for (const [sourceName, source] of Object.entries(provenance.sources)) {
    const isRepresented = source.membershipPrefixes?.some(prefix => memberships.some(id => id.startsWith(prefix)))
      || source.documentOwners?.some(filename => sourceDocuments.includes(filename));
    if (!isRepresented) continue;
    const attribution = source.attribution ?? `${sourceName === 'ePodgorica' ? 'ePodgorica' : sourceName} (${source.sourceUi}; ${source.license})`;
    assert.ok(release.attribution.includes(attribution), `missing ${sourceName} attribution`);
  }
});
