// One-time version-5 merged seed CLI. It reads today's sources and writes four new files plus a review report into a
// scratch directory. It never writes into data/sources or changes the current bundle.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {contractsDirectoryFrom} from '../contracts.mjs';
import {readSeedSources} from './merged-shared.mjs';
import {seedRelief} from './relief.mjs';
import {seedRims} from './rims.mjs';
import {seedSettlements} from './settlements.mjs';
import {seedStops} from './stops.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const sourcesDirectory = path.join(repositoryRoot, 'data/sources');
const optionNames = new Set(['--contracts-directory', '--sources-directory', '--python']);

function requireCondition(condition, message) {
  if (!condition) throw new Error(`seed-v5: ${message}`);
}

function optionValue(argv, flag, fallback) {
  const index = argv.indexOf(flag);
  if (index < 0) return fallback;
  const value = argv[index + 1];
  requireCondition(value && !value.startsWith('--'), `${flag} needs a value`);
  return value;
}

// Follow symlinks through the nearest existing ancestor: the output directory itself is usually not created yet.
function realPathOfExistingAncestor(candidate) {
  let current = candidate;
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return fs.realpathSync(current);
}

function outputDirectoryFrom(argv) {
  const positionals = argv.filter((argument, index) =>
    !argument.startsWith('--') && !optionNames.has(argv[index - 1]));
  requireCondition(positionals.length === 1,
    'Usage: merged.mjs <output-directory> --contracts-directory <directory> [--sources-directory <directory>]');
  const resolved = path.resolve(positionals[0]);
  const guarded = realPathOfExistingAncestor(sourcesDirectory);
  const actual = realPathOfExistingAncestor(resolved);
  requireCondition(
    actual !== guarded && !actual.startsWith(`${guarded}${path.sep}`),
    'refuses to write into data/sources'
  );
  return resolved;
}

function resultsByFilename(results) {
  return {
    'settlements.geojson': {
      collection: results.settlements.collection,
      inputs: results.settlements.report.inputs,
      outputs: {
        settlement: results.settlements.report.outputs.settlements,
        'settlement-area': results.settlements.report.outputs.settlementAreas
      },
      appliedOwnerDecisions: results.settlements.report.appliedOwnerDecisions,
      unconverted: results.settlements.report.unconverted,
      validation: results.settlements.report.validation
    },
    'relief.geojson': {
      collection: results.relief.collection,
      inputs: results.relief.report.inputs,
      outputs: results.relief.report.outputs,
      addressLinks: results.relief.report.addressLinks,
      warnings: results.relief.report.warnings,
      violations: results.relief.report.violations,
      crossings: results.relief.report.crossings,
      validation: results.relief.report.validation
    },
    'canyon-rims.geojson': {
      collection: results.rims.collection,
      inputs: results.rims.report.inputs,
      outputs: {rim: results.rims.report.outputs.canyonRims},
      warnings: results.rims.report.warnings,
      linksByRiver: results.rims.report.linksByRiver,
      validation: results.rims.report.validation
    },
    'transport-stops.geojson': {
      collection: results.stops.collection,
      inputs: results.stops.report.inputs,
      outputs: {stop: results.stops.report.outputs.stops},
      validation: results.stops.report.validation
    }
  };
}

function buildReport(entries, results) {
  const validation = Object.fromEntries(Object.entries(entries).map(([filename, entry]) =>
    [filename, entry.validation]));
  return {
    validation: {
      status: Object.values(validation).every(item => item.status === 'passed') ? 'passed' : 'failed',
      files: validation
    },
    inputs: Object.fromEntries(Object.entries(entries).map(([filename, entry]) => [filename, entry.inputs])),
    outputs: Object.fromEntries(Object.entries(entries).map(([filename, entry]) => [filename, entry.outputs])),
    appliedOwnerDecisions: Object.fromEntries(Object.entries(entries).map(([filename, entry]) =>
      [filename, entry.appliedOwnerDecisions ?? []])),
    unconverted: Object.fromEntries(Object.entries(entries).map(([filename, entry]) =>
      [filename, entry.unconverted ?? []])),
    warnings: Object.fromEntries(Object.entries(entries).map(([filename, entry]) =>
      [filename, entry.warnings ?? []])),
    relief: {
      matching: results.relief.report.matching,
      addressLinks: results.relief.report.addressLinks,
      violations: results.relief.report.violations,
      crossings: results.relief.report.crossings,
      checks: results.relief.report.checks
    },
    riverLinks: results.rims.report.linksByRiver
  };
}

function writeOutputs(outputDirectory, entries, report) {
  fs.mkdirSync(outputDirectory, {recursive: true});
  for (const [filename, entry] of Object.entries(entries)) {
    fs.writeFileSync(path.join(outputDirectory, filename), `${JSON.stringify(entry.collection, null, 2)}\n`);
  }
  const reportPath = path.join(outputDirectory, 'seed-v5-merged-report.json');
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  return reportPath;
}

function formatCounts(counts) {
  return Object.entries(counts).map(([name, count]) => `${name}=${count}`).join(', ') || 'none';
}

// An operator must see which source objects were left out without opening the report file.
function describeUnconverted(item) {
  const lostFacts = item['facts lost'] ?? {};
  const name = lostFacts.name ?? lostFacts['name:en'] ?? 'unnamed';
  return `    ${item.entityId}: ${name} (${item.reason})`;
}

function printSummary(outputDirectory, reportPath, report) {
  console.log(`Version-5 merged seed written to ${outputDirectory}`);
  for (const [filename, counts] of Object.entries(report.outputs)) {
    console.log(`  ${filename}: ${formatCounts(counts)}`);
  }
  for (const [section, itemsByFile] of [
    ['Unconverted', report.unconverted],
    ['Warnings', report.warnings]
  ]) {
    for (const [filename, items] of Object.entries(itemsByFile)) {
      console.log(`  ${section} in ${filename}: ${items.length}`);
      if (section === 'Unconverted') {
        for (const item of items) console.log(describeUnconverted(item));
      }
    }
  }
  for (const [filename, decisions] of Object.entries(report.appliedOwnerDecisions)) {
    console.log(`  Applied owner decisions in ${filename}: ${decisions.length}`);
    for (const decision of decisions) {
      console.log(`    ${decision.entityId}: ${decision.outcome} -> ${decision.settlementEntityId}`);
    }
  }
  for (const violation of report.relief.violations) {
    console.log(`  Summit height finding: ${violation.name} (ele ${violation.ele} m, ` +
      `enclosing contour ${violation.enclosingContourElevation} m)`);
  }
  console.log(`Review report: ${reportPath}`);
  console.log(`Contract validation: ${report.validation.status}`);
}

function main() {
  const argv = process.argv.slice(2);
  const contractsDirectory = contractsDirectoryFrom(argv, 'merged.mjs');
  const outputDirectory = outputDirectoryFrom(argv);
  const sourceDirectory = path.resolve(optionValue(argv, '--sources-directory', sourcesDirectory));
  const python = optionValue(argv, '--python', process.env.PYTHON || 'python3');
  const sources = readSeedSources(sourceDirectory);
  const options = {contractsDirectory, python};
  const results = {
    settlements: seedSettlements(sources, options),
    relief: seedRelief(sources, options),
    rims: seedRims(sources, options),
    stops: seedStops(sources, options)
  };
  const entries = resultsByFilename(results);
  const report = buildReport(entries, results);
  const reportPath = writeOutputs(outputDirectory, entries, report);
  printSummary(outputDirectory, reportPath, report);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
