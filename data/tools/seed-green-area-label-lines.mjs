import {createHash} from 'node:crypto';
import {readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {greenAreaLabelLines} from './green-area-labels.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sourcesDirectory = path.join(repositoryRoot, 'data/sources');
const derivationRule = 'greenAreaLabelLines from data/tools/green-area-labels.mjs';
const geometryTolerance = 1e-12;
const lineEndpointInset = 1e-6;

function compareText(first, second) {
  return first < second ? -1 : first > second ? 1 : 0;
}

function crossProduct(first, second) {
  return first[0] * second[1] - first[1] * second[0];
}

function pointOnSegment(point, start, end) {
  const direction = [end[0] - start[0], end[1] - start[1]];
  const offset = [point[0] - start[0], point[1] - start[1]];
  const product = crossProduct(direction, offset);
  const scale = Math.max(1, Math.hypot(...direction));
  if (Math.abs(product) > geometryTolerance * scale) return false;
  return (
    point[0] >= Math.min(start[0], end[0]) - geometryTolerance
    && point[0] <= Math.max(start[0], end[0]) + geometryTolerance
    && point[1] >= Math.min(start[1], end[1]) - geometryTolerance
    && point[1] <= Math.max(start[1], end[1]) + geometryTolerance
  );
}

function pointPositionInRing(point, ring) {
  let isInside = false;
  for (let index = 0; index < ring.length; index += 1) {
    const start = ring[index];
    const end = ring[(index + 1) % ring.length];
    if (pointOnSegment(point, start, end)) return 'boundary';
    const crossesRay = (start[1] > point[1]) !== (end[1] > point[1]);
    if (!crossesRay) continue;
    const intersectionLongitude = start[0]
      + ((point[1] - start[1]) * (end[0] - start[0])) / (end[1] - start[1]);
    if (point[0] < intersectionLongitude) isInside = !isInside;
  }
  return isInside ? 'inside' : 'outside';
}

function polygonCoversPoint(point, rings) {
  const outerPosition = pointPositionInRing(point, rings[0]);
  if (outerPosition === 'outside') return false;
  return rings.slice(1).every(ring => pointPositionInRing(point, ring) !== 'inside');
}

function lineFraction(point, start, direction, squaredLength) {
  const offset = [point[0] - start[0], point[1] - start[1]];
  return (offset[0] * direction[0] + offset[1] * direction[1]) / squaredLength;
}

function addRingIntersectionFractions(fractions, start, direction, ring) {
  for (let index = 0; index < ring.length; index += 1) {
    const ringStart = ring[index];
    const ringEnd = ring[(index + 1) % ring.length];
    const edge = [ringEnd[0] - ringStart[0], ringEnd[1] - ringStart[1]];
    const offset = [ringStart[0] - start[0], ringStart[1] - start[1]];
    const denominator = crossProduct(direction, edge);

    if (Math.abs(denominator) <= geometryTolerance) {
      if (Math.abs(crossProduct(offset, direction)) > geometryTolerance) continue;
      const squaredLength = direction[0] ** 2 + direction[1] ** 2;
      for (const point of [ringStart, ringEnd]) {
        const fraction = lineFraction(point, start, direction, squaredLength);
        if (fraction >= -geometryTolerance && fraction <= 1 + geometryTolerance) {
          fractions.push(Math.max(0, Math.min(1, fraction)));
        }
      }
      continue;
    }

    const lineFractionAtIntersection = crossProduct(offset, edge) / denominator;
    const edgeFractionAtIntersection = crossProduct(offset, direction) / denominator;
    if (
      lineFractionAtIntersection >= -geometryTolerance
      && lineFractionAtIntersection <= 1 + geometryTolerance
      && edgeFractionAtIntersection >= -geometryTolerance
      && edgeFractionAtIntersection <= 1 + geometryTolerance
    ) {
      fractions.push(Math.max(0, Math.min(1, lineFractionAtIntersection)));
    }
  }
}

function pointAlongLine(line, fraction) {
  return [
    line[0][0] + (line[1][0] - line[0][0]) * fraction,
    line[0][1] + (line[1][1] - line[0][1]) * fraction
  ];
}

function clipLineToPolygon(line, rings) {
  const start = line[0];
  const direction = [line[1][0] - start[0], line[1][1] - start[1]];
  const squaredLength = direction[0] ** 2 + direction[1] ** 2;
  if (squaredLength === 0) return null;

  const fractions = [0, 1];
  for (const ring of rings) {
    addRingIntersectionFractions(fractions, start, direction, ring);
  }
  fractions.sort((first, second) => first - second);
  const uniqueFractions = fractions.filter((fraction, index) =>
    index === 0 || fraction - fractions[index - 1] > geometryTolerance
  );

  let longestInterval = null;
  for (let index = 0; index < uniqueFractions.length - 1; index += 1) {
    const intervalStart = uniqueFractions[index];
    const intervalEnd = uniqueFractions[index + 1];
    if (intervalEnd - intervalStart <= geometryTolerance) continue;
    const midpoint = pointAlongLine(line, (intervalStart + intervalEnd) / 2);
    if (!polygonCoversPoint(midpoint, rings)) continue;
    if (
      longestInterval === null
      || intervalEnd - intervalStart > longestInterval[1] - longestInterval[0]
    ) {
      longestInterval = [intervalStart, intervalEnd];
    }
  }

  if (longestInterval === null) return null;
  const intervalWidth = longestInterval[1] - longestInterval[0];
  const inset = Math.min(lineEndpointInset, intervalWidth / 4);
  const startFraction = longestInterval[0] + inset;
  const endFraction = longestInterval[1] - inset;
  return [pointAlongLine(line, startFraction), pointAlongLine(line, endFraction)];
}

function clipLineToOwner(line, geometry) {
  const polygons = geometry.type === 'MultiPolygon'
    ? geometry.coordinates
    : geometry.type === 'Polygon' ? [geometry.coordinates] : [];
  const clippedLines = polygons
    .map(rings => clipLineToPolygon(line, rings))
    .filter(Boolean);
  clippedLines.sort((first, second) => {
    const firstLength = Math.hypot(first[1][0] - first[0][0], first[1][1] - first[0][1]);
    const secondLength = Math.hypot(second[1][0] - second[0][0], second[1][1] - second[0][1]);
    return secondLength - firstLength || compareText(JSON.stringify(first), JSON.stringify(second));
  });
  return clippedLines[0] ?? null;
}

export function createGreenAreaLabelLineSeed({
  greenAreasCollection,
  greenKinds,
  stageDocumentHash
}) {
  if (!Array.isArray(greenKinds) || !Array.isArray(greenAreasCollection?.features)) {
    throw new TypeError('Green label seed requires canonical owners and green kinds');
  }
  if (!/^[a-f0-9]{64}$/.test(stageDocumentHash ?? '')) {
    throw new TypeError('Green label seed requires the canonical stage document SHA-256');
  }

  const ownerFeatures = greenAreasCollection.features.filter(feature =>
    feature.properties?.kind !== 'shade'
    && feature.properties?.greenAreaEntityId === undefined
  );
  const protectedAreas = ownerFeatures.filter(
    feature => feature.properties.kind === 'protected-area'
  );
  const namedGreenAreas = ownerFeatures.filter(feature =>
    greenKinds.includes(feature.properties.kind) && feature.properties.name
  );
  const shownNames = new Set(namedGreenAreas.map(feature => feature.properties.name));
  const expectedOwners = [
    ...namedGreenAreas,
    ...protectedAreas.filter(feature =>
      feature.properties.name && !shownNames.has(feature.properties.name)
    )
  ];

  const ownerById = new Map();
  for (const owner of ownerFeatures) {
    const entityId = owner.properties.entityId;
    if (ownerById.has(entityId)) {
      throw new Error(`${entityId}: multiple canonical owners share one identity`);
    }
    ownerById.set(entityId, owner);
  }

  const derivedLabelFeatures = greenAreaLabelLines(
    ownerFeatures,
    greenKinds,
    protectedAreas
  );
  const labelLinesByOwnerId = new Map();
  for (const feature of derivedLabelFeatures) {
    const entityId = feature.properties.entityId;
    const owner = ownerById.get(entityId);
    const labelLine = clipLineToOwner(feature.geometry.coordinates, owner.geometry);
    if (labelLine === null) continue;
    labelLinesByOwnerId.set(entityId, [
      ...(labelLinesByOwnerId.get(entityId) ?? []),
      labelLine
    ]);
  }
  const expectedOwnerIds = new Set(expectedOwners.map(feature => feature.properties.entityId));
  if (expectedOwnerIds.size !== expectedOwners.length) {
    throw new Error('Named canonical green and protected-area owners must have unique identities');
  }
  const ownerPlacements = [...expectedOwnerIds].sort(compareText).map(entityId => {
    const ownerLines = labelLinesByOwnerId.get(entityId) ?? [];
    if (ownerLines.length === 0) {
      throw new Error(`${entityId}: no long-axis line lies inside its canonical owner`);
    }
    ownerLines.sort((first, second) => {
      const firstLength = Math.hypot(first[1][0] - first[0][0], first[1][1] - first[0][1]);
      const secondLength = Math.hypot(second[1][0] - second[0][0], second[1][1] - second[0][1]);
      return secondLength - firstLength || compareText(JSON.stringify(first), JSON.stringify(second));
    });
    return {entityId, labelLine: ownerLines[0]};
  });

  return {
    format: 'cg-map/green-area-label-lines/v1',
    derivedFrom: {
      rule: derivationRule,
      greenKinds,
      stageDocument: {
        file: 'green-areas.geojson',
        sha256: stageDocumentHash
      }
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
  const [stageFlag, stageName, outputFlag, outputName] = process.argv.slice(2);
  if (stageFlag !== '--stage' || !stageName || outputFlag !== '--output' || !outputName) {
    throw new Error(
      'Usage: node tools/seed-green-area-label-lines.mjs --stage <stage-directory> --output <file>'
    );
  }

  const stageDirectory = path.resolve(stageName);
  const greenAreasPath = path.join(stageDirectory, 'green-areas.geojson');
  const stageReportPath = path.join(stageDirectory, 'stage-report.json');
  const provenancePath = path.join(sourcesDirectory, 'provenance.json');
  const greenAreasCollection = readJson(greenAreasPath);
  const stageReport = readJson(stageReportPath);
  const provenance = readJson(provenancePath);
  const greenKinds = provenance.relief.buildParameters.greenKinds;
  const stageDocumentHash = sha256File(greenAreasPath);
  if (stageReport.documentHashes?.['green-areas.geojson'] !== stageDocumentHash) {
    throw new Error('Canonical stage green-areas.geojson hash does not match stage-report.json');
  }
  const seed = createGreenAreaLabelLineSeed({
    greenAreasCollection,
    greenKinds,
    stageDocumentHash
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
  process.stdout.write(
    `Wrote ${seed.ownerPlacements.length} canonical green label-line placements to ${outputPath}\n`
  );
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main();
}