import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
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
const packScript = path.join(root, 'data/tools/pack.py');
const comparisonScript = path.join(root, 'data/tools/compare-archives.py');
const committedReleasePath = path.join(root, 'data/artifacts/release.json');
const supportedBuildOptions = new Set([
  '--fixture-bundle', '--source-directory', '--output-directory',
  '--contracts-directory', '--python'
]);

function readJsonFile(filePath, description) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`${description}: cannot read valid JSON at ${filePath}`, {cause: error});
  }
}

function canonicalDocumentHashes(canonicalBundleDirectory) {
  // Hash exact source bytes instead of a parsed and re-serialized representation.
  const canonicalDocumentHashes = {};
  for (const filename of [...CANONICAL_SOURCE_FILES].sort()) {
    const bytes = fs.readFileSync(path.join(canonicalBundleDirectory, filename));
    canonicalDocumentHashes[filename] = crypto.createHash('sha256').update(bytes).digest('hex');
  }
  return canonicalDocumentHashes;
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
    if (typeof source.attribution !== 'string' || !source.attribution.trim()) {
      throw new Error(`Canonical provenance source ${sourceName} has no attribution`);
    }
    attributions.push(source.attribution);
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

function assertOutputDirectory(outputDirectory, requiresTemporaryDirectory) {
  // Fixture outputs are disposable; source builds replace Data's owned artifact directory atomically.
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

function publishArchiveFiles(stagedArtifactDirectory, outputDirectory, release) {
  // Publish only after packing, content-addressing and comparison have all succeeded.
  const filenames = [release.archive.file, 'release.json', 'map-catalog.json'];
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
  fixtureBundleDirectory,
  sourceDirectory: requestedSourceDirectory,
  outputDirectory,
  contractsDirectory,
  pythonExecutable = 'python3'
}) {
  const fixture = Boolean(fixtureBundleDirectory);
  const sourceDirectory = requestedSourceDirectory ?? (
    fixture ? undefined : path.join(root, 'data/sources')
  );
  const hasSourceDirectory = Boolean(sourceDirectory);
  if ((fixture && hasSourceDirectory) || !outputDirectory || !contractsDirectory) {
    throw new Error('Canonical archive build requires one source or fixture bundle plus output and contracts directories');
  }
  const inputDirectory = fixture ? fixtureBundleDirectory : sourceDirectory;
  if (!path.isAbsolute(inputDirectory) || !path.isAbsolute(outputDirectory) || !path.isAbsolute(contractsDirectory)) {
    throw new Error('Canonical archive source, output, and contracts paths must be absolute');
  }

  const realInputDirectory = fs.realpathSync(inputDirectory);
  if (!fs.statSync(realInputDirectory).isDirectory()) {
    throw new Error('Source directory must be an existing directory');
  }
  const realOutputDirectory = assertOutputDirectory(outputDirectory, fixture);
  assertDirectoriesDoNotOverlap(realInputDirectory, realOutputDirectory, 'Canonical archive build');
  if (!fs.statSync(contractsDirectory).isDirectory()) {
    throw new Error(`Contracts directory does not exist: ${contractsDirectory}`);
  }

  const workspaceDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-map-canonical-archive-'));
  try {
    let canonicalBundleDirectory = realInputDirectory;
    let archiveMetadata;
    if (fixture) {
      readCanonicalBundle(realInputDirectory, contractsDirectory);
      canonicalBundleDirectory = path.join(workspaceDirectory, 'canonical-bundle');
      fs.mkdirSync(canonicalBundleDirectory);
      for (const filename of CANONICAL_SOURCE_FILES) {
        fs.copyFileSync(path.join(realInputDirectory, filename), path.join(canonicalBundleDirectory, filename));
      }
      archiveMetadata = {
        fixture: true,
        description: 'Synthetic canonical fixture',
        attribution: 'Synthetic fixture',
        source: {canonicalDocumentHashes: canonicalDocumentHashes(canonicalBundleDirectory)}
      };
    } else {
      readCanonicalBundle(realInputDirectory, contractsDirectory, {allowAdditionalFiles: true});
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
      const buildDirectory = path.join(root, '.build');
      fs.mkdirSync(buildDirectory, {recursive: true});
      runPythonScript(pythonExecutable, comparisonScript, [
        '--committed-release', committedReleasePath,
        '--candidate-release', path.join(stagedArtifactDirectory, 'release.json'),
        '--output-json', path.join(buildDirectory, 'archive-comparison.json'),
        '--output-markdown', path.join(buildDirectory, 'archive-comparison.md')
      ], 'Canonical archive comparison');
    }
    publishArchiveFiles(stagedArtifactDirectory, realOutputDirectory, release);
    return release;
  } finally {
    fs.rmSync(workspaceDirectory, {recursive: true, force: true});
  }
}

function optionValue(argv, option) {
  const optionIndex = argv.indexOf(option);
  return optionIndex < 0 ? undefined : argv[optionIndex + 1];
}

function assertSupportedOptions(argv) {
  for (let index = 0; index < argv.length; index += 2) {
    const option = argv[index];
    if (!supportedBuildOptions.has(option)) throw new Error(`Unknown option: ${option}`);
  }
}

function runBuild(argv) {
  assertSupportedOptions(argv);
  const fixtureBundleDirectory = optionValue(argv, '--fixture-bundle');
  const sourceDirectory = optionValue(argv, '--source-directory');
  const outputDirectory = optionValue(argv, '--output-directory');
  const contractsDirectory = optionValue(argv, '--contracts-directory');
  const pythonExecutable = optionValue(argv, '--python') ?? 'python3';
  const hasConflictingInputs = fixtureBundleDirectory && sourceDirectory;
  if (hasConflictingInputs || !outputDirectory || !contractsDirectory) {
    throw new Error(
      'Usage: node tools/build-canonical-archive.mjs [--fixture-bundle <directory> '
      + '| --source-directory <directory>] --output-directory <directory> '
      + '--contracts-directory <directory> [--python <executable>]'
    );
  }
  buildCanonicalArchive({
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
