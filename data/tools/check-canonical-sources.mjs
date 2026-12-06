import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {validatePendingBundle} from './validate-pending-data.mjs';

const dataDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDirectory = path.join(dataDirectory, 'sources');
const contractsDirectory = path.join(dataDirectory, 'node_modules/@ivanov-gv/map-contracts');

const {stops} = validatePendingBundle(sourceDirectory, {
  contractsDirectory,
  allowAdditionalFiles: true
});
console.log(`Validated all 13 canonical documents and normalized transit with ${stops} canonical stops.`);
