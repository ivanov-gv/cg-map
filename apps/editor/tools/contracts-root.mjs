import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {pinnedContractsRoot} from '../tests/pinned-contracts.mjs';

// Every editor build uses the package versions pinned by this app unless a caller explicitly overrides a root.

// Returns the contracts root for this run; an explicitly empty input is a configuration error, not a silent fallback.
export function resolveContractsRoot() {
  if ('MAP_CONTRACTS_ROOT' in process.env && !process.env.MAP_CONTRACTS_ROOT) {
    throw new Error('MAP_CONTRACTS_ROOT is set but empty; test targets must resolve @ivanov-gv/map-contracts');
  }
  return process.env.MAP_CONTRACTS_ROOT ? path.resolve(process.env.MAP_CONTRACTS_ROOT) : pinnedContractsRoot;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(resolveContractsRoot());
