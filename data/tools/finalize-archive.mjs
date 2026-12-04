import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

// Content-addresses an archive in its artifact directory and records release metadata.
export function finalizeArchive({directory, archiveMetadataPath} = {}) {
  const artifactDirectory = path.resolve(directory ?? path.join(root, 'data/artifacts'));
  const metadataPath = archiveMetadataPath ? path.resolve(archiveMetadataPath) : undefined;
  const provenance = metadataPath ? undefined : readJson(path.join(root, 'data/sources/provenance.json'));
  const archiveMetadata = metadataPath ? readJson(metadataPath) : undefined;
  const releasePath = path.join(artifactDirectory, 'release.json');
  const previous = fs.existsSync(releasePath) ? readJson(releasePath) : null;
  const temporaryArchiveName = 'montenegro.pmtiles';
  const input = fs.existsSync(path.join(artifactDirectory, temporaryArchiveName))
    ? temporaryArchiveName
    : previous?.archive.file ?? fs.readdirSync(artifactDirectory)
      .find(filename => /^montenegro-[a-f0-9]+\.pmtiles$/.test(filename));
  if (!input) throw new Error(`No PMTiles archive found in ${artifactDirectory}`);

  const inputPath = path.join(artifactDirectory, input);
  const bytes = fs.readFileSync(inputPath);
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  const file = `montenegro-${hash.slice(0, 16)}.pmtiles`;
  if (input !== file) fs.renameSync(inputPath, path.join(artifactDirectory, file));

  const releaseMetadata = archiveMetadata
    ? {
      version: 1,
      ...(archiveMetadata.fixture === true ? {fixture: true} : {}),
      sourceTimestamp: archiveMetadata.sourceTimestamp,
      coverage: archiveMetadata.coverage,
      attribution: archiveMetadata.attribution,
      source: archiveMetadata.source
    }
    : {
      version: 1,
      sourceTimestamp: provenance.upstream_snapshot,
      coverage: provenance.coverage
    };
  const release = {...releaseMetadata, archive: {file, sha256: hash, bytes: bytes.length}};
  fs.writeFileSync(releasePath, `${JSON.stringify(release, null, 2)}\n`);
  console.log('Recorded data release:', file);
  return release;
}

function optionValue(argv, option) {
  const optionIndex = argv.indexOf(option);
  return optionIndex < 0 ? undefined : argv[optionIndex + 1];
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    finalizeArchive({
      directory: optionValue(process.argv.slice(2), '--directory'),
      archiveMetadataPath: optionValue(process.argv.slice(2), '--metadata-file')
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
