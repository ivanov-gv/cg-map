import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {pinnedContractsRoot} from '../tests/pinned-contracts.mjs';

// Returns the pinned contracts root unless a caller selects a candidate package explicitly.
export function resolveContractsRoot() {
  if ('MAP_CONTRACTS_ROOT' in process.env && !process.env.MAP_CONTRACTS_ROOT) {
    throw new Error('MAP_CONTRACTS_ROOT is set but empty; it must resolve @ivanov-gv/map-contracts');
  }
  return process.env.MAP_CONTRACTS_ROOT
    ? path.resolve(process.env.MAP_CONTRACTS_ROOT)
    : pinnedContractsRoot;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(resolveContractsRoot());
