// Replays pending-bundle editor corrections over refreshed upstream facts. A reviewed fact wins with a non-blocking
// warning; an object deleted upstream is restored; a local deletion stays deleted. The ledger itself is not changed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {contractsDirectoryFrom} from './contracts.mjs';
import {applyPendingChangeset} from './pending-bundle.mjs';
import {validateEditorCorrections, validateEditorMergeReport} from './validate-pending-data.mjs';

const ledgerFilename = 'editor-corrections.json';
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const operationFields = ['filename', 'operation', 'reference', 'beforeFingerprint', 'before', 'after'];

function readLedger(directory, contractsDirectory) {
  const file = path.join(directory, ledgerFilename);
  const ledger = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, 'utf8'))
    : {version: 1, corrections: []};
  if (ledger?.version !== 1 || !Array.isArray(ledger.corrections)) {
    throw new Error(`${ledgerFilename} has an invalid shape`);
  }
  return validateEditorCorrections(ledger, {contractsDirectory});
}

function replayedChangeset(ledger, directory, now) {
  const operations = ledger.corrections.map(correction =>
    Object.fromEntries(operationFields.map(field => [field, correction[field]]))
  );
  const bases = {};
  for (const filename of new Set(operations.map(({filename}) => filename))) {
    const file = path.join(directory, filename);
    if (!fs.existsSync(file)) throw new Error(`Changeset refused: ${filename} does not exist in the pending bundle`);
    bases[filename] = sha256(fs.readFileSync(file));
  }
  return {
    version: 3,
    id: 'replayed-corrections',
    createdAt: now,
    author: 'Corrections ledger',
    reason: 'Reviewed corrections kept over a data refresh',
    bases,
    operations
  };
}

// Returns the structured merge report and how many historical operations were placed. One unreadable correction leaves
// every reviewed file untouched.
export function replayPendingCorrections(
  directory,
  {now = new Date().toISOString(), contractsDirectory, checkFinalData} = {}
) {
  const ledger = readLedger(directory, contractsDirectory);
  if (ledger.corrections.length === 0) {
    const report = {version: 1, applied: [], conflicts: [], warnings: []};
    validateEditorMergeReport(report, {contractsDirectory});
    return {operations: 0, files: [], report};
  }
  const changeset = replayedChangeset(ledger, directory, now);
  const summary = applyPendingChangeset(changeset, directory, {
    mode: 'upstream',
    now,
    contractsDirectory,
    checkFinalData,
    recordCorrections: false,
    allowRepeatedTargets: true
  });
  return {operations: summary.operations, files: summary.files, report: summary.report};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const contractsDirectory = contractsDirectoryFrom(argv, 'replay-pending-corrections.mjs');
  const directory = argv.find((argument, index) => !argument.startsWith('--') && argv[index - 1] !== '--contracts-directory');
  if (!directory) {
    throw new Error('Usage: replay-pending-corrections.mjs <pending-directory> --contracts-directory <directory>');
  }
  const {operations, files, report} = replayPendingCorrections(directory, {contractsDirectory});
  for (const warning of report.warnings) {
    console.log(`${warning.filename} ${warning.entityId}: ${warning.code} (${warning.facts.join(', ') || 'object'})`);
  }
  console.log(`Replayed ${operations} corrections into ${files.join(', ') || 'no files'}; ${report.warnings.length} need a look.`);
}
