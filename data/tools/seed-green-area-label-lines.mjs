import {createHash} from 'node:crypto';
import {readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {greenAreaLabelLines} from './green-area-labels.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sourcesDirectory = path.join(repositoryRoot, 'data/sources');

function compareText(first, second) {
  return first < second ? -1 : first > second ? 1 : 0;
}

export function createGreenAreaLabelLineSeed({
  landCollection,
  protectedAreasCollection,
  greenKinds,
  sourceHashes
}) {
  if (!Array.isArray(greenKinds) || !Array.isArray(sourceHashes)) {
    throw new TypeError('Green label seed requires green kinds and source hashes');
  }

  const labelFeatures = greenAreaLabelLines(
    landCollection.features,
    greenKinds,
    protectedAreasCollection.features
  );
  const seenOwnerIds = new Set();
  const ownerPlacements = [];
  for (const feature of labelFeatures) {
    const entityId = feature.properties.entityId;
    if (seenOwnerIds.has(entityId)) {
      throw new Error(`${entityId}: multiple label lines for one owner identity`);
    }
    seenOwnerIds.add(entityId);
    ownerPlacements.push({
      entityId: feature.properties.entityId,
      labelLine: feature.geometry.coordinates
    });
  }
  ownerPlacements.sort((first, second) => compareText(first.entityId, second.entityId));

  return {
    format: 'cg-map/green-area-label-lines/v1',
    derivedFrom: {
      greenKinds,
      sourceHashes: Object.fromEntries(
        [...sourceHashes].sort(([first], [second]) => compareText(first, second))
      )
    },
    ownerPlacements
  };
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function main() {
  const [outputFlag, outputName] = process.argv.slice(2);
  if (outputFlag !== '--output' || !outputName) {
    throw new Error('Usage: node tools/seed-green-area-label-lines.mjs --output <file>');
  }

  const landPath = path.join(sourcesDirectory, 'land.geojson');
  const protectedAreasPath = path.join(sourcesDirectory, 'protected-areas.geojson');
  const provenancePath = path.join(sourcesDirectory, 'provenance.json');
  const landCollection = readJson(landPath);
  const protectedAreasCollection = readJson(protectedAreasPath);
  const provenance = readJson(provenancePath);
  const greenKinds = provenance.relief.buildParameters.greenKinds;
  const sourceHashes = [
    ['land.geojson', sha256File(landPath)],
    ['protected-areas.geojson', sha256File(protectedAreasPath)]
  ];
  const seed = createGreenAreaLabelLineSeed({
    landCollection,
    protectedAreasCollection,
    greenKinds,
    sourceHashes
  });
  const outputPath = path.resolve(repositoryRoot, outputName);
  const temporaryPath = `${outputPath}.${process.pid}.tmp`;
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(seed, null, 2)}\n`);
    renameSync(temporaryPath, outputPath);
  } catch (error) {
    rmSync(temporaryPath, {force: true});
    throw error;
  }
  process.stdout.write(`Wrote ${seed.ownerPlacements.length} green label-line placements to ${outputPath}\n`);
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main();
}