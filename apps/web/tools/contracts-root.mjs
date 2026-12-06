import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {pinnedContractsRoot} from '../tests/pinned-contracts.mjs';

// Every Web build uses the exact map-contracts version pinned in this app's package.json.

// Returns the contracts root for this run; an explicitly empty input is a configuration error, not a silent fallback.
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
