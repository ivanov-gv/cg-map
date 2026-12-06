import {readFile, readdir, mkdir, writeFile} from 'node:fs/promises';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {pathToFileURL} from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import {parseSource} from './changeset-sources.mjs';
import {CANONICAL_SOURCE_FILES} from './canonical-tile-layers.mjs';
import {contractsDirectoryFrom, readContract} from './contracts.mjs';
import {validateCanonicalDocuments} from './validate-pending-data.mjs';
import {assertDirectoriesDoNotOverlap, replaceDirectory} from './staged-directory.mjs';

const contractFilename = 'editor-bundle.schema.json';

// Every source of an object on the map. Earlier versions are frozen; the editor still reads them.
export const currentBundleVersion = 3;

// The pinned 0.1.0 contract is flat, while HEAD lists its versions in oneOf. Only HEAD can publish the current version.
function contractVersion(contract) {
  if (!contract.oneOf) {
    return 1;
  }
  const version = contract.oneOf.at(-1)?.properties.version.const;
  if (version !== currentBundleVersion) {
    throw new Error(`Editor bundle: contract has no version ${currentBundleVersion}`);
  }
  return version;
}

async function readBundleContract(contractLocation) {
  if (!contractLocation) {
    throw new Error(`writeEditorBundle: ${contractFilename} path is required`);
  }
  try {
    return JSON.parse(await readFile(contractLocation, 'utf8'));
  } catch (error) {
    throw new Error(`writeEditorBundle: cannot read ${contractFilename} at ${contractLocation}`, {cause: error});
  }
}

function contractFileSet(contract, version) {
  const branch = contract.oneOf
    ? contract.oneOf.find(entry => entry.properties.version.const === version)
    : contract;
  if (!branch) {
    throw new Error(`Editor bundle: contract has no version ${version}`);
  }
  return branch.properties.layers.items.properties.filename.enum;
}

// A source file without an editing mode must fail here, not later in the browser.
function assertContractFileSet(sourceFiles, contractFiles) {
  const isContractFileSet = JSON.stringify(sourceFiles) === JSON.stringify([...contractFiles].sort());
  if (!isContractFileSet) {
    throw new Error(
      `Editor bundle: sources must be exactly ${contractFiles.join(', ')}; found ${sourceFiles.join(', ')}`
    );
  }
}

function manifestFilenames(contract) {
  const versionSix = contract.oneOf?.find(entry => entry.properties.version.const === 6);
  const filenames = versionSix?.properties.layers.items.properties.filename.enum;
  if (!Array.isArray(filenames)) {
    throw new Error('Editor bundle: contract has no version 6 filename registration');
  }
  return filenames;
}

// Transit JSON stores several top-level record arrays rather than one GeoJSON features array.
function expectedCanonicalManifest(documents, sourceBytes, contract) {
  const layers = manifestFilenames(contract).map(filename => {
    const bytes = sourceBytes.get(filename);
    const document = documents.get(filename);
    const recordCollections = Array.isArray(document.features)
      ? [document.features]
      : Object.values(document).filter(Array.isArray);
    const featureCount = recordCollections.reduce(
      (recordCount, records) => recordCount + records.length,
      0
    );
    return {
      filename,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
      featureCount
    };
  });
  return {version: 6, layers};
}

function validateManifest(manifest, contractDirectory) {
  const schema = readContract(contractDirectory, contractFilename);
  const ajv = new Ajv2020({strict: false});
  const validate = ajv.compile(schema);
  if (!validate(manifest)) {
    throw new Error(`manifest.json: ${ajv.errorsText(validate.errors)}`);
  }
}

function assertCanonicalBundleDirectory(sourceDirectory, allowAdditionalFiles) {
  const entries = fs.readdirSync(sourceDirectory, {withFileTypes: true});
  const filenames = entries.filter(entry => entry.isFile()).map(entry => entry.name).sort();
  const hasOnlyFiles = entries.length === filenames.length;
  if (allowAdditionalFiles) {
    const hasEveryCanonicalSource = CANONICAL_SOURCE_FILES.every(filename => filenames.includes(filename));
    if (hasOnlyFiles && hasEveryCanonicalSource) return;
    throw new Error('Canonical sources: directory must contain every v6 source file and no subdirectories');
  }
  const expectedFiles = [...CANONICAL_SOURCE_FILES, 'manifest.json'].sort();
  const expectedSources = [...CANONICAL_SOURCE_FILES].sort();
  const hasManifest = filenames.includes('manifest.json');
  const expected = hasManifest ? expectedFiles : expectedSources;
  if (!hasOnlyFiles || JSON.stringify(filenames) !== JSON.stringify(expected)) {
    throw new Error(
      `Canonical bundle: directory must contain exactly the 13 v6 source files${hasManifest ? ' and manifest.json' : ''}`
    );
  }
}

// Reads and validates a complete v6 bundle without changing its exact source bytes.
export function readCanonicalBundle(sourceDirectory, contractDirectory, {allowAdditionalFiles = false} = {}) {
  if (!contractDirectory) {
    throw new Error('readCanonicalBundle: a contracts directory is required');
  }
  assertCanonicalBundleDirectory(sourceDirectory, allowAdditionalFiles);

  const documents = new Map();
  const sourceBytes = new Map();
  for (const filename of CANONICAL_SOURCE_FILES) {
    const bytes = fs.readFileSync(path.join(sourceDirectory, filename));
    let document;
    try {
      document = JSON.parse(bytes.toString('utf8'));
    } catch (error) {
      throw new Error(`${filename}: invalid JSON`, {cause: error});
    }
    sourceBytes.set(filename, bytes);
    documents.set(filename, document);
  }

  validateCanonicalDocuments(documents, {contractsDirectory: contractDirectory});
  const contract = readContract(contractDirectory, contractFilename);
  const expectedManifest = expectedCanonicalManifest(documents, sourceBytes, contract);
  validateManifest(expectedManifest, contractDirectory);
  const manifestPath = path.join(sourceDirectory, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    validateManifest(manifest, contractDirectory);
    if (!isDeepStrictEqual(manifest, expectedManifest)) {
      throw new Error('Canonical bundle: manifest checks do not match the source files');
    }
  }
  return {documents, sourceBytes, manifest: expectedManifest};
}

// Writes a schema-checked canonical source package while retaining each reviewed file byte-for-byte.
export function writeCanonicalBundle(sourceDirectory, outputDirectory, contractDirectory) {
  const {sourceBytes, manifest} = readCanonicalBundle(sourceDirectory, contractDirectory);
  const outputPath = path.resolve(outputDirectory);
  assertDirectoriesDoNotOverlap(sourceDirectory, outputPath, 'Canonical bundle');

  replaceDirectory(outputPath, stagedDirectory => {
    for (const filename of CANONICAL_SOURCE_FILES) {
      fs.writeFileSync(path.join(stagedDirectory, filename), sourceBytes.get(filename));
    }
    fs.writeFileSync(path.join(stagedDirectory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  });
  return manifest;
}

// Bundle the reviewed source snapshot; no geography is regenerated and sources are never modified.
// Hashes bind array-index identities to exactly this revision rather than pretending they are stable IDs. A consumer
// loading this tool from the published data package passes its own contract path, which is not part of that package.
export async function writeEditorBundle(sourceDirectory, outputDirectory, contractLocation) {
  const contract = await readBundleContract(contractLocation);
  const version = contractVersion(contract);
  const contractFiles = contractFileSet(contract, version);
  const directoryEntries = await readdir(sourceDirectory);
  const sourceFiles = directoryEntries
    .filter(name => contractFiles.includes(name))
    .sort();
  assertContractFileSet(sourceFiles, contractFiles);
  const layers = [];
  await mkdir(outputDirectory, {recursive: true});
  for (const filename of sourceFiles) {
    const bytes = await readFile(path.join(sourceDirectory, filename));
    const collection = parseSource(filename, bytes);
    if (collection.type !== 'FeatureCollection' || !Array.isArray(collection.features)) {
      throw new Error(`Editor bundle: ${filename} is not a FeatureCollection`);
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    layers.push({filename, sha256, bytes: bytes.length, featureCount: collection.features.length});
    await writeFile(path.join(outputDirectory, filename), bytes);
  }
  const manifest = {version, layers};
  await writeFile(path.join(outputDirectory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

function optionValue(argv, option) {
  const optionIndex = argv.indexOf(option);
  return optionIndex < 0 ? undefined : argv[optionIndex + 1];
}

function runCanonicalBundleCommand(argv) {
  const sourceDirectory = optionValue(argv, '--canonical-source');
  const outputDirectory = optionValue(argv, '--output-directory');
  if (!sourceDirectory || !outputDirectory) {
    throw new Error(
      'Usage: node tools/editor-bundle.mjs --canonical-source <directory> --output-directory <directory> '
      + '--contracts-directory <directory>'
    );
  }
  const contractDirectory = contractsDirectoryFrom(argv, 'node tools/editor-bundle.mjs --canonical-source');
  const manifest = writeCanonicalBundle(sourceDirectory, outputDirectory, contractDirectory);
  console.log(`Canonical v6 bundle: ${manifest.layers.length} files in ${outputDirectory}`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const argv = process.argv.slice(2);
  if (argv.length > 0) {
    try {
      runCanonicalBundleCommand(argv);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
