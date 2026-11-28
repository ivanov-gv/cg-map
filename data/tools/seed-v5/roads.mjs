// Seeds version-5 roads.geojson once from today's roads, road nodes and turn restrictions. The work is split by step:
// source indexing, turn rules, junctions, streets, road parts, validation and this CLI. Nothing writes into data/sources.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {contractsDirectoryFrom, readContract} from '../contracts.mjs';
import {validateSourceEntities} from '../entity-identity.mjs';
import {greenAreaTest} from '../green-areas.mjs';
import {serializeSourceCollection} from '../source-json.mjs';
import {junctionFeature, interiorNodePlans, junctionPlans} from './roads-junctions.mjs';
import {roadParts} from './roads-ways.mjs';
import {
  formatFacts,
  junctionOnlyFields,
  readJson,
  requireFact,
  restrictionOnlyFields,
  sortedKeys
} from './roads-shared.mjs';
import {sourceIndex} from './roads-source.mjs';
import {buildStreets} from './roads-streets.mjs';
import {restrictionFeatures, restrictionPlans} from './roads-turn-rules.mjs';
import {validateSeededRoads} from './roads-validation.mjs';

export {validateSeededRoads};

const toolDirectory = path.dirname(fileURLToPath(import.meta.url));
const defaultSourcesDirectory = path.resolve(toolDirectory, '../../sources');
export const seedReportFileName = 'roads-seed-report.json';

function convertPathClass(value, road, isInGreenArea) {
  if (value === 'trail') return 'trail';
  if (value !== 'main') return undefined;
  return isInGreenArea(road) ? 'park' : 'city';
}

function buildRoadParts(roadRules, roadSource, interior, junctions, streets, restrictions) {
  const ownedFields = new Set([
    'name', 'name:en', 'pathClass', 'streetEntityId', 'startNode', 'endNode',
    ...junctionOnlyFields,
    ...restrictionOnlyFields
  ]);
  const copiedFields = new Set(Object.keys(roadRules.properties).filter(field => !ownedFields.has(field)));
  const droppedFields = [];
  const droppedKeys = new Set();
  const isInGreenArea = greenAreaTest(roadSource.land, roadSource.greenKinds);
  const junctionIds = new Set(junctions.keys());
  const roadFeatures = [];

  for (const [roadIndex, feature] of roadSource.roads.entries()) {
    roadFeatures.push(...roadParts(feature, {
      interior,
      junctions: junctionIds,
      restrictions,
      roadIndex,
      copiedFields,
      fieldRules: roadRules.properties,
      droppedFields,
      droppedKeys,
      pathClass: convertPathClass(feature.properties.pathClass, feature, isInGreenArea),
      streetEntityId: streets.streetOfRoad.get(roadIndex)
    }));
  }
  return {roadFeatures, droppedFields};
}

function buildSeedReport({roadSource, streets, restrictions, interior, roadFeatures, droppedFields, junctionCount}) {
  const countPathClass = pathClass => roadFeatures.filter(feature =>
    feature.properties.pathClass === pathClass
  ).length;
  return {
    streets: streets.features.length,
    streetGroups: streets.features.length + streets.collisions.length,
    roadParts: roadFeatures.length,
    roads: roadSource.roads.length,
    junctions: junctionCount,
    restrictions: restrictions.plans.length,
    splitRoads: interior.plans.reduce((total, plan) => total + plan.roadIndexes.length, 0),
    unconvertedNodes: interior.unconverted,
    streetIdentityCollisions: streets.collisions,
    droppedFields,
    pathClasses: {
      park: countPathClass('park'),
      city: countPathClass('city'),
      trail: countPathClass('trail')
    }
  };
}

export function seedRoads({sourceDirectory = defaultSourcesDirectory, contractsDirectory}) {
  requireFact(contractsDirectory, 'A contracts directory is required to seed version-5 roads');
  const roadRules = readContract(contractsDirectory, 'editor-layers.json').bundleRules['5'].layers['roads.geojson'];
  const roadSource = sourceIndex(sourceDirectory);
  validateSourceEntities(readJson(sourceDirectory, 'roads.geojson'), {
    label: 'roads.geojson',
    contractsDirectory
  });

  const restrictions = restrictionPlans(roadSource);
  const interior = interiorNodePlans(roadSource, restrictions.unsplittableRoadIds, restrictions);
  const junctions = junctionPlans(roadSource, restrictions, interior);
  const streets = buildStreets(roadSource);
  const {roadFeatures, droppedFields} = buildRoadParts(
    roadRules, roadSource, interior, junctions, streets, restrictions
  );
  const features = [
    ...streets.features,
    ...roadFeatures,
    ...[...junctions.values()].map(junctionFeature),
    ...restrictionFeatures(restrictions.plans)
  ];
  const report = buildSeedReport({
    roadSource,
    streets,
    restrictions,
    interior,
    roadFeatures,
    droppedFields,
    junctionCount: junctions.size
  });
  return {
    collection: {entitySchemaVersion: 1, features, type: 'FeatureCollection'},
    report
  };
}

export function seededRoadsBytes(collection) {
  return serializeSourceCollection(collection);
}

function printReport(report, reportPath) {
  for (const node of report.unconvertedNodes) {
    console.log(
      `Unconverted road node ${node.entityId} kind ${node.kind} at ${JSON.stringify(node.position)}: ` +
      `${node.reason}. Facts lost: ${formatFacts(node['facts lost'])}`
    );
  }
  for (const field of report.droppedFields) {
    console.log(`Omitted value ${field.entityId} ${field.field} ${field.value}`);
  }
  for (const collision of report.streetIdentityCollisions) {
    console.log(
      `Street identity collision ${collision.entityId}: ${collision.reason}. ` +
      `Contract: ${collision.contractLines.join(' | ')}. ` +
      `Facts lost: ${formatFacts(collision['facts lost'])}`
    );
  }
  console.log(`Wrote seed report ${reportPath}.`);
}

export function main(argv = process.argv.slice(2)) {
  const outputArgument = argv[0];
  requireFact(
    outputArgument && !outputArgument.startsWith('--'),
    'Usage: roads.mjs <output-directory> --contracts-directory <directory> [--sources-directory <directory>]'
  );
  const contractsDirectory = contractsDirectoryFrom(argv, 'roads.mjs');
  const sourcesOption = argv.indexOf('--sources-directory');
  const sourceDirectory = sourcesOption >= 0 ? path.resolve(argv[sourcesOption + 1]) : defaultSourcesDirectory;
  const outputDirectory = path.resolve(outputArgument);
  requireFact(
    outputDirectory !== defaultSourcesDirectory && !outputDirectory.startsWith(`${defaultSourcesDirectory}${path.sep}`),
    'roads.mjs refuses to write into data/sources'
  );

  const {collection, report} = seedRoads({sourceDirectory, contractsDirectory});
  fs.mkdirSync(outputDirectory, {recursive: true});
  const reportPath = path.join(outputDirectory, seedReportFileName);
  fs.writeFileSync(reportPath, `${JSON.stringify(sortedKeys(report), null, 2)}\n`);
  printReport(report, reportPath);
  validateSeededRoads(collection, contractsDirectory);

  const roadsPath = path.join(outputDirectory, 'roads.geojson');
  fs.writeFileSync(roadsPath, seededRoadsBytes(collection));
  console.log(
    `Seeded ${report.roadParts} road parts, ${report.streets} streets, ${report.junctions} junctions and ` +
    `${report.restrictions} turn rules into ${roadsPath}. ` +
    `${report.unconvertedNodes.length} road node${report.unconvertedNodes.length === 1 ? '' : 's'} left unconverted. ` +
    `${report.droppedFields.length} stored value${report.droppedFields.length === 1 ? '' : 's'} outside the ` +
    `version-5 contract omitted. ${report.streetIdentityCollisions.length} street identity collision` +
    `${report.streetIdentityCollisions.length === 1 ? '' : 's'} reported. Version-5 validation passed.`
  );
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
