import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {readVerifiedRelease} from './app-data.mjs';
import {validatePendingBundle} from './validate-pending-data.mjs';

const defaultDataDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const defaultContractsDirectory = path.join(defaultDataDirectory, 'node_modules/@ivanov-gv/map-contracts');

export function checkCanonicalSources({
  dataDirectory = defaultDataDirectory,
  contractsDirectory = defaultContractsDirectory
} = {}) {
  const resolvedDataDirectory = path.resolve(dataDirectory);
  const sourceDirectory = path.join(resolvedDataDirectory, 'sources');
  const {stops} = validatePendingBundle(sourceDirectory, {
    contractsDirectory,
    allowAdditionalFiles: true
  });
  readVerifiedRelease(resolvedDataDirectory);
  return {stops};
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const {stops} = checkCanonicalSources();
  console.log(`Validated all 13 canonical documents and normalized transit with ${stops} canonical stops.`);
}
