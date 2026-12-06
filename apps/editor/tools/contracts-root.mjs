import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {pinnedContractsRoot} from '../tests/pinned-contracts.mjs';

// Every editor build uses this app's pinned contracts unless a caller explicitly overrides the root; an empty input is
// an error, and a release refuses a root outside the pin.
export function resolveContractsRoot(options = {}) {
  if ('MAP_CONTRACTS_ROOT' in process.env && !process.env.MAP_CONTRACTS_ROOT) {
    throw new Error('MAP_CONTRACTS_ROOT is set but empty; test targets must resolve @ivanov-gv/map-contracts');
  }
  const selectedRoot = process.env.MAP_CONTRACTS_ROOT
    ? path.resolve(process.env.MAP_CONTRACTS_ROOT)
    : pinnedContractsRoot;
  if (options.release && selectedRoot !== pinnedContractsRoot) {
    throw new Error(`A release build must bundle the pinned @ivanov-gv/map-contracts, not ${selectedRoot}`);
  }
  return selectedRoot;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(resolveContractsRoot());
