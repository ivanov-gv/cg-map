import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const sourceDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../sources');
const transitRoutes = JSON.parse(fs.readFileSync(path.join(sourceDirectory, 'transit-routes.json'), 'utf8'));
const transitPathProvenance = JSON.parse(fs.readFileSync(
  path.join(sourceDirectory, 'transit-paths.provenance.json'),
  'utf8'
));
const routedVariants = transitRoutes.variants.filter(variant => Array.isArray(variant.path));
const totalStoredPoints = routedVariants.reduce((sum, variant) => sum + variant.path.length, 0);

test('stored transit paths retain the reviewed 1 m detail point count', () => {
  assert.equal(totalStoredPoints, 17_762,
    'stored paths must be simplified at 1 m tolerance without losing the reviewed level of detail');
});

test('transit path provenance records the reviewed simplification', () => {
  assert.deepEqual(transitPathProvenance.simplification, {
    method: 'Douglas-Peucker',
    tolerance_metres: 1
  });
});