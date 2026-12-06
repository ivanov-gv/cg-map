import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {isDeepStrictEqual} from 'node:util';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {CANONICAL_SOURCE_FILES} from './canonical-tile-layers.mjs';
import {buildCanonicalTiles} from './build-tiles.mjs';
import {assertDirectoriesDoNotOverlap, replaceDirectory} from './staged-directory.mjs';
import {finalizeArchive} from './finalize-archive.mjs';
import {readCanonicalBundle} from './editor-bundle.mjs';
import {compileCanonicalAppData} from './canonical-app-data.mjs';
import {validateCanonicalMapCatalog} from './validate-pending-data.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const provenancePath = path.join(root, 'data/sources/provenance.json');
const attributionDefinitionsPath = path.join(root, 'data/tools/archive-attribution.json');
const packScript = path.join(root, 'data/tools/pack.py');
const comparisonScript = path.join(root, 'data/tools/compare-archives.py');
const committedReleasePath = path.join(root, 'data/artifacts/release.json');
const stageReportFilename = 'stage-report.json';
const sha256Pattern = /^[a-f0-9]{64}$/;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readJsonFile(filePath, description) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`${description}: cannot read valid JSON at ${filePath}`, {cause: error});
  }
}

function requireString(record, key, description) {
  const value = record?.[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${description}: ${key} is required`);
  }
  return value;
}

function requireSha256(value, description) {
  if (typeof value !== 'string' || !sha256Pattern.test(value)) {
    throw new Error(`${description} must be a SHA-256 digest`);
  }
  return value;
}

function assertCandidateFiles(candidateDirectory) {
  // Reject hidden or stale inputs before the candidate is used to create tiles.
  const entries = fs.readdirSync(candidateDirectory, {withFileTypes: true});
  const filenames = entries.filter(entry => entry.isFile()).map(entry => entry.name).sort();
  const expectedFilenames = [...CANONICAL_SOURCE_FILES, stageReportFilename].sort();
  const containsOnlyFiles = entries.length === filenames.length;
  if (!containsOnlyFiles || JSON.stringify(filenames) !== JSON.stringify(expectedFilenames)) {
    throw new Error(
      `Canonical archive candidate must contain exactly the 13 canonical documents and ${stageReportFilename}`
    );
  }
}

function copyCandidateFiles(candidateDirectory, canonicalBundleDirectory, stageReportPath) {
  // Keep the staging result read-only and build from an isolated canonical source set.
  fs.mkdirSync(canonicalBundleDirectory);
  for (const filename of CANONICAL_SOURCE_FILES) {
    fs.copyFileSync(path.join(candidateDirectory, filename), path.join(canonicalBundleDirectory, filename));
  }
  fs.copyFileSync(path.join(candidateDirectory, stageReportFilename), stageReportPath);
}

function sortedSha256Map(values, description) {
  if (!isRecord(values) || Object.keys(values).length === 0) {
    throw new Error(`${description} must contain reviewed source hashes`);
  }
  // Stable code-point order keeps content-addressed release metadata locale-independent.
  const sortedEntries = Object.entries(values).sort(([firstFilename], [secondFilename]) => {
    if (firstFilename < secondFilename) return -1;
    if (firstFilename > secondFilename) return 1;
    return 0;
  });
  const hashes = {};
  for (const [filename, hash] of sortedEntries) {
    if (filename.trim() === '') throw new Error(`${description} contains an empty source filename`);
    hashes[filename] = requireSha256(hash, `${description}.${filename}`);
  }
  return hashes;
}

function readVerifiedPbfInput(stageReport) {
  // A declared digest is not evidence that the staging process verified the input bytes.
  const pbfInput = stageReport.pbfInput;
  if (!isRecord(pbfInput) || pbfInput.verified !== true) {
    throw new Error(`${stageReportFilename}: pbfInput.verified must be true`);
  }
  const expectedPbfSha256 = requireSha256(
    pbfInput.expectedSha256,
    `${stageReportFilename}: pbfInput.expectedSha256`
  );
  const actualPbfSha256 = requireSha256(
    pbfInput.actualSha256,
    `${stageReportFilename}: pbfInput.actualSha256`
  );
  if (actualPbfSha256 !== expectedPbfSha256) {
    throw new Error(`${stageReportFilename}: verified PBF hash does not match the expected hash`);
  }
  const pbfReadBy = pbfInput.readBy;
  const hasPbfReaders = Array.isArray(pbfReadBy)
    && pbfReadBy.length > 0
    && pbfReadBy.every(reader => typeof reader === 'string' && reader.trim() !== '');
  if (!hasPbfReaders) {
    throw new Error(`${stageReportFilename}: pbfInput.readBy must name the stages that read the PBF`);
  }
  return {sha256: actualPbfSha256, readBy: pbfReadBy};
}

function readProvenanceValue(record, fieldPath, description) {
  let value = record;
  for (const field of fieldPath) value = value?.[field];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${description} must be a non-empty string`);
  }
  return value;
}

function canonicalCandidateAttribution(provenance, pbfSha256, reviewedSourceHashes) {
  // Share the fixed attribution strings with the legacy packer and gate source notices on stage inputs.
  const definitions = readJsonFile(attributionDefinitionsPath, 'Archive attribution definitions');
  const attributionParts = [];
  for (const [sourceName, definition] of Object.entries(definitions)) {
    const sourceFiles = definition.candidateReviewedSources ?? [];
    const isPbfSource = definition.candidateInput === 'pbf' && Boolean(pbfSha256);
    const isReviewedSource = sourceFiles.some(filename => Object.hasOwn(reviewedSourceHashes, filename));
    if (!isPbfSource && !isReviewedSource) continue;

    let attribution = definition.attribution;
    if (Array.isArray(definition.provenanceFields)) {
      const sourceProvenance = definition.provenanceFile === 'data/sources/provenance.json'
        ? provenance
        : readJsonFile(path.join(root, definition.provenanceFile), `${sourceName} attribution provenance`);
      const sourceDetails = definition.provenanceFields.map(fieldPath =>
        readProvenanceValue(sourceProvenance, fieldPath, `${sourceName} attribution provenance`)
      );
      attribution = definition.label
        ? `${definition.label} (${sourceDetails.join('; ')})`
        : sourceDetails.join('; ');
    }
    if (typeof attribution !== 'string' || attribution.trim() === '') {
      throw new Error(`Archive attribution definition ${sourceName} is missing attribution text`);
    }
    attributionParts.push(attribution);
  }
  if (attributionParts.length === 0) {
    throw new Error('Archive attribution has no source recorded by this candidate');
  }
  return attributionParts.join('; ');
}

function readCommittedArchiveMetadata(pbfSha256, reviewedSourceHashes) {
  // Bind the candidate's verified PBF to the snapshot and licences used by the current release.
  const provenance = readJsonFile(provenancePath, 'Committed data provenance');
  const committedPbfSha256 = requireSha256(provenance.input_pbf_sha256, 'Committed data provenance.input_pbf_sha256');
  if (pbfSha256 !== committedPbfSha256) {
    throw new Error(`${stageReportFilename}: PBF hash does not match committed provenance`);
  }
  const sourceTimestamp = requireString(provenance, 'upstream_snapshot', 'Committed data provenance');
  if (!Number.isFinite(Date.parse(sourceTimestamp))) {
    throw new Error('Committed data provenance.upstream_snapshot must be a valid timestamp');
  }
  const coverage = requireString(provenance, 'coverage', 'Committed data provenance');
  const reliefSource = requireString(provenance.relief?.sources, 'contour', 'Committed relief provenance.sources');
  const attribution = canonicalCandidateAttribution(provenance, pbfSha256, reviewedSourceHashes);
  const description = `${coverage} OSM ${sourceTimestamp.slice(0, 10)}. Relief: ${reliefSource}.`;

  return {sourceTimestamp, coverage, description, attribution};
}

function canonicalDocumentHashes(canonicalBundleDirectory) {
  // Hash exact staged bytes instead of a parsed and re-serialized representation.
  const canonicalDocumentHashes = {};
  for (const filename of [...CANONICAL_SOURCE_FILES].sort()) {
    const bytes = fs.readFileSync(path.join(canonicalBundleDirectory, filename));
    canonicalDocumentHashes[filename] = crypto.createHash('sha256').update(bytes).digest('hex');
  }
  return canonicalDocumentHashes;
}

function canonicalDocumentCounts(canonicalBundleDirectory) {
  // Match stage-report semantics while measuring the exact copied canonical document set.
  const documentCounts = {};
  for (const filename of CANONICAL_SOURCE_FILES) {
    const document = readJsonFile(path.join(canonicalBundleDirectory, filename), filename);
    if (filename.endsWith('.geojson')) {
      if (!Array.isArray(document?.features)) {
        throw new Error(`${filename} must contain a GeoJSON feature array`);
      }
      documentCounts[filename] = document.features.length;
      continue;
    }

    if (!isRecord(document)) throw new Error(`${filename} must contain a JSON object`);
    const arrays = Object.entries(document)
      .filter(([, value]) => Array.isArray(value))
      .sort(([firstKey], [secondKey]) => firstKey.localeCompare(secondKey));
    documentCounts[filename] = Object.fromEntries(arrays.map(([key, value]) => [key, value.length]));
  }
  return documentCounts;
}

function sourceMembershipIds(canonicalBundleDirectory) {
  const memberships = new Set();
  for (const filename of CANONICAL_SOURCE_FILES) {
    const document = readJsonFile(path.join(canonicalBundleDirectory, filename), filename);
    const records = document.features ?? Object.values(document).filter(Array.isArray).flat();
    for (const record of records) {
      for (const membership of (record.properties ?? record).sourceMemberships ?? []) {
        memberships.add(membership.sourceEntityId);
      }
    }
  }
  return memberships;
}

function sourceIsPresent(source, memberships, documentHashes) {
  const hasMembership = source.membershipPrefixes?.some(prefix =>
    [...memberships].some(entityId => entityId.startsWith(prefix))
  );
  const hasOwnerDocument = source.documentOwners?.some(filename => Object.hasOwn(documentHashes, filename));
  return hasMembership || hasOwnerDocument;
}

function canonicalSourceMetadata(canonicalBundleDirectory) {
  const provenance = readJsonFile(provenancePath, 'Canonical provenance');
  const documentHashes = canonicalDocumentHashes(canonicalBundleDirectory);
  const memberships = sourceMembershipIds(canonicalBundleDirectory);
  const attributions = [];
  for (const [sourceName, source] of Object.entries(provenance.sources)) {
    if (!sourceIsPresent(source, memberships, documentHashes)) continue;
    if (source.attribution) attributions.push(source.attribution);
    else attributions.push(`${sourceName === 'ePodgorica' ? 'ePodgorica' : sourceName} (${source.sourceUi}; ${source.license})`);
  }
  if (attributions.length === 0) throw new Error('Canonical provenance has no attribution for source documents');
  const {openStreetMap, copernicus} = provenance.sources;
  return {
    sourceTimestamp: openStreetMap.snapshot,
    coverage: provenance.coverage,
    description: `${provenance.coverage} OSM ${openStreetMap.snapshot.slice(0, 10)}. Relief: ${copernicus.reliefSource}.`,
    attribution: attributions.join('; '),
    source: {canonicalDocumentHashes: documentHashes}
  };
}

function assertStageDocumentCounts(stageReport, actualCounts) {
  const reportedCounts = stageReport.documentCounts;
  if (!isRecord(reportedCounts)) {
    throw new Error(`${stageReportFilename}: documentCounts must record every canonical document`);
  }
  for (const [filename, actualCount] of Object.entries(actualCounts)) {
    if (!isDeepStrictEqual(reportedCounts[filename], actualCount)) {
      throw new Error(`${stageReportFilename}: documentCounts do not match ${filename}`);
    }
  }
  const unexpectedDocuments = Object.keys(reportedCounts).filter(filename =>
    !CANONICAL_SOURCE_FILES.includes(filename)
  );
  if (unexpectedDocuments.length > 0) {
    throw new Error(`${stageReportFilename}: documentCounts contain unexpected documents`);
  }
}

function assertStageDocumentHashes(stageReport, actualHashes) {
  const reportedHashes = stageReport.documentHashes;
  if (!isRecord(reportedHashes)) {
    throw new Error(`${stageReportFilename}: documentHashes must record every canonical document`);
  }
  for (const [filename, actualHash] of Object.entries(actualHashes)) {
    const reportedHash = requireSha256(reportedHashes[filename], `${stageReportFilename}: documentHashes.${filename}`);
    if (reportedHash !== actualHash) {
      throw new Error(`${stageReportFilename}: documentHashes do not match ${filename}`);
    }
  }
  const unexpectedDocuments = Object.keys(reportedHashes).filter(filename =>
    !CANONICAL_SOURCE_FILES.includes(filename)
  );
  if (unexpectedDocuments.length > 0) {
    throw new Error(`${stageReportFilename}: documentHashes contain unexpected documents`);
  }
}

function createArchiveMetadata(stageReportPath, canonicalBundleDirectory) {
  // Assemble stable archive metadata only from verified candidate and committed provenance facts.
  const stageReport = readJsonFile(stageReportPath, stageReportFilename);
  if (stageReport.format !== 'cg-map canonical full-stage report v1') {
    throw new Error(`${stageReportFilename}: unsupported stage report format`);
  }
  if (stageReport.isComplete !== true || !Array.isArray(stageReport.blockers) || stageReport.blockers.length > 0) {
    throw new Error(`${stageReportFilename}: candidate is incomplete or has blockers`);
  }
  const reusedStages = stageReport.reusedStages;
  const hasValidReusedStages = Array.isArray(reusedStages)
    && reusedStages.every(stage => typeof stage === 'string' && stage.trim() !== '')
    && new Set(reusedStages).size === reusedStages.length;
  if (!hasValidReusedStages) {
    throw new Error(`${stageReportFilename}: reusedStages must list the stages reused by this candidate`);
  }

  const pbfInput = readVerifiedPbfInput(stageReport);
  const reviewedSourceHashes = sortedSha256Map(
    stageReport.reviewedSourceHashes,
    `${stageReportFilename}: reviewedSourceHashes`
  );
  const archiveMetadata = readCommittedArchiveMetadata(pbfInput.sha256, reviewedSourceHashes);
  const documentCounts = canonicalDocumentCounts(canonicalBundleDirectory);
  assertStageDocumentCounts(stageReport, documentCounts);
  const documentHashes = canonicalDocumentHashes(canonicalBundleDirectory);
  assertStageDocumentHashes(stageReport, documentHashes);

  return {
    ...archiveMetadata,
    source: {
      pbfSha256: pbfInput.sha256,
      pbfReadBy: pbfInput.readBy,
      reviewedSourceHashes,
      canonicalDocumentHashes: documentHashes,
      reusedStages
    }
  };
}

function assertOutputDirectory(outputDirectory, requiresTemporaryDirectory) {
  // Candidate previews must stay disposable; the reviewed build replaces Data's owned artifact directory atomically.
  if (!path.isAbsolute(outputDirectory)) {
    throw new Error('OUTPUT must be an absolute directory path');
  }
  const outputInfo = fs.lstatSync(outputDirectory);
  if (!outputInfo.isDirectory() || outputInfo.isSymbolicLink()) {
    throw new Error('OUTPUT must be an existing, non-symlink directory');
  }
  const realOutputDirectory = fs.realpathSync(outputDirectory);
  if (!requiresTemporaryDirectory) return realOutputDirectory;
  const realTempDirectory = fs.realpathSync(os.tmpdir());
  const relativeOutput = path.relative(realTempDirectory, realOutputDirectory);
  const isInTempDirectory = relativeOutput !== ''
    && relativeOutput !== '..'
    && !relativeOutput.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relativeOutput);
  if (!isInTempDirectory) {
    throw new Error('OUTPUT must be under the system temp directory; shared repository paths are not allowed');
  }
  if (fs.readdirSync(realOutputDirectory).length > 0) {
    throw new Error('OUTPUT must be empty');
  }
  return realOutputDirectory;
}

function runPythonScript(pythonExecutable, scriptPath, args, description) {
  const result = spawnSync(pythonExecutable, [scriptPath, ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw new Error(`${description}: ${result.error.message}`, {cause: result.error});
  if (result.status !== 0) throw new Error(`${description} exited with status ${result.status}`);
}

function publishArchiveFiles(stagedArtifactDirectory, outputDirectory, release, fixture) {
  // Publish only after packing, content-addressing and comparison have all succeeded.
  const filenames = [
    release.archive.file,
    'release.json',
    'map-catalog.json',
    ...(fixture ? [] : ['archive-comparison.json', 'archive-comparison.md'])
  ];
  replaceDirectory(outputDirectory, stagedOutputDirectory => {
    for (const filename of filenames) {
      fs.copyFileSync(
        path.join(stagedArtifactDirectory, filename),
        path.join(stagedOutputDirectory, filename)
      );
    }
  });
}

// Re-read the bundle after tile generation so its documents do not overlap the tile indexes in memory.
function writeCanonicalMapCatalog(canonicalBundleDirectory, contractsDirectory, catalogPath, allowAdditionalFiles) {
  const {documents} = readCanonicalBundle(canonicalBundleDirectory, contractsDirectory, {allowAdditionalFiles});
  const catalog = {version: 1, ...compileCanonicalAppData(documents)};
  validateCanonicalMapCatalog(catalog, {contractsDirectory});
  fs.writeFileSync(catalogPath, JSON.stringify(catalog));
}

export function buildCanonicalArchive({
  candidateDirectory,
  fixtureBundleDirectory,
  sourceDirectory,
  outputDirectory,
  contractsDirectory,
  pythonExecutable = 'python3'
}) {
  // Build from an immutable candidate in scratch, then publish the complete artifact set.
  const fixture = Boolean(fixtureBundleDirectory);
  const hasCandidate = Boolean(candidateDirectory);
  const hasSourceDirectory = Boolean(sourceDirectory);
  if ((hasCandidate + fixture + hasSourceDirectory) !== 1 || !outputDirectory || !contractsDirectory) {
    throw new Error('Canonical archive build requires one source, candidate, or fixture bundle plus output and contracts directories');
  }
  const inputDirectory = fixture ? fixtureBundleDirectory : candidateDirectory ?? sourceDirectory;
  if (!path.isAbsolute(inputDirectory) || !path.isAbsolute(outputDirectory) || !path.isAbsolute(contractsDirectory)) {
    throw new Error('Canonical archive candidate, output, and contracts paths must be absolute');
  }

  const realCandidateDirectory = fs.realpathSync(inputDirectory);
  if (!fs.statSync(realCandidateDirectory).isDirectory()) {
    throw new Error('CANDIDATE must be an existing directory');
  }
  const realOutputDirectory = assertOutputDirectory(outputDirectory, !hasSourceDirectory);
  assertDirectoriesDoNotOverlap(realCandidateDirectory, realOutputDirectory, 'Canonical archive build');
  if (hasCandidate) assertCandidateFiles(realCandidateDirectory);
  if (!fs.statSync(contractsDirectory).isDirectory()) {
    throw new Error(`Contracts directory does not exist: ${contractsDirectory}`);
  }

  const workspaceDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-canonical-archive-'));
  try {
    let canonicalBundleDirectory = path.join(workspaceDirectory, 'canonical-bundle');
    const stageReportPath = path.join(workspaceDirectory, stageReportFilename);
    let archiveMetadata;
    if (fixture) {
      readCanonicalBundle(realCandidateDirectory, contractsDirectory);
      fs.mkdirSync(canonicalBundleDirectory);
      for (const filename of CANONICAL_SOURCE_FILES) {
        fs.copyFileSync(path.join(realCandidateDirectory, filename), path.join(canonicalBundleDirectory, filename));
      }
      archiveMetadata = {
        fixture: true,
        description: 'Synthetic canonical fixture',
        attribution: 'Synthetic fixture',
        source: {canonicalDocumentHashes: canonicalDocumentHashes(canonicalBundleDirectory)}
      };
    } else if (hasCandidate) {
      copyCandidateFiles(realCandidateDirectory, canonicalBundleDirectory, stageReportPath);
      archiveMetadata = createArchiveMetadata(stageReportPath, canonicalBundleDirectory);
    } else {
      readCanonicalBundle(realCandidateDirectory, contractsDirectory, {allowAdditionalFiles: true});
      canonicalBundleDirectory = realCandidateDirectory;
      archiveMetadata = canonicalSourceMetadata(canonicalBundleDirectory);
    }
    const archiveMetadataPath = path.join(workspaceDirectory, 'archive-metadata.json');
    fs.writeFileSync(archiveMetadataPath, `${JSON.stringify(archiveMetadata, null, 2)}\n`);

    const tilesDirectory = path.join(workspaceDirectory, 'tiles');
    buildCanonicalTiles(canonicalBundleDirectory, tilesDirectory, {
      contractsDirectory,
      allowAdditionalFiles: hasSourceDirectory
    });

    const stagedArtifactDirectory = path.join(workspaceDirectory, 'artifacts');
    fs.mkdirSync(stagedArtifactDirectory);
    const archivePath = path.join(stagedArtifactDirectory, 'montenegro.pmtiles');
    const catalogPath = path.join(stagedArtifactDirectory, 'map-catalog.json');
    writeCanonicalMapCatalog(canonicalBundleDirectory, contractsDirectory, catalogPath, hasSourceDirectory);
    runPythonScript(pythonExecutable, packScript, [
      '--tiles-directory', tilesDirectory,
      '--output-file', archivePath,
      '--archive-metadata-file', archiveMetadataPath
    ], 'Canonical PMTiles pack');

    const release = finalizeArchive({directory: stagedArtifactDirectory, archiveMetadataPath});
    if (!fixture) {
      runPythonScript(pythonExecutable, comparisonScript, [
        '--committed-release', committedReleasePath,
        '--candidate-release', path.join(stagedArtifactDirectory, 'release.json'),
        '--output-json', path.join(stagedArtifactDirectory, 'archive-comparison.json'),
        '--output-markdown', path.join(stagedArtifactDirectory, 'archive-comparison.md')
      ], 'Canonical archive comparison');
    }
    publishArchiveFiles(stagedArtifactDirectory, realOutputDirectory, release, fixture);
    return release;
  } finally {
    fs.rmSync(workspaceDirectory, {recursive: true, force: true});
  }
}

function optionValue(argv, option) {
  const optionIndex = argv.indexOf(option);
  return optionIndex < 0 ? undefined : argv[optionIndex + 1];
}

function runBuild(argv) {
  const candidateDirectory = optionValue(argv, '--candidate');
  const fixtureBundleDirectory = optionValue(argv, '--fixture-bundle');
  const sourceDirectory = optionValue(argv, '--source-directory');
  const outputDirectory = optionValue(argv, '--output-directory');
  const contractsDirectory = optionValue(argv, '--contracts-directory');
  const pythonExecutable = optionValue(argv, '--python') ?? 'python3';
  const inputCount = Number(Boolean(candidateDirectory)) + Number(Boolean(fixtureBundleDirectory))
    + Number(Boolean(sourceDirectory));
  if (inputCount !== 1 || !outputDirectory || !contractsDirectory) {
    throw new Error(
      'Usage: node tools/build-canonical-archive.mjs (--candidate <directory> | --fixture-bundle <directory> '
      + '| --source-directory <directory>) --output-directory <directory> '
      + '--contracts-directory <directory> [--python <executable>]'
    );
  }
  buildCanonicalArchive({
    candidateDirectory,
    fixtureBundleDirectory,
    sourceDirectory,
    outputDirectory,
    contractsDirectory,
    pythonExecutable
  });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    runBuild(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
