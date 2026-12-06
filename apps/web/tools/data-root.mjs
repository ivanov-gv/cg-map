import path from 'node:path';
import {pinnedDataRoot} from '../tests/pinned-data.mjs';

// Every Web build uses the exact map-data version pinned in this app's package.json.
export function resolveDataRoot(options = {}) {
  if ('MAP_DATA_ROOT' in process.env && !process.env.MAP_DATA_ROOT) {
    throw new Error('MAP_DATA_ROOT is set but empty; test targets must resolve the pinned @ivanov-gv/map-data package');
  }
  const selectedRoot = process.env.MAP_DATA_ROOT ? path.resolve(process.env.MAP_DATA_ROOT) : pinnedDataRoot;
  if (options.release && selectedRoot !== pinnedDataRoot) {
    throw new Error(`A release build must bundle the pinned @ivanov-gv/map-data, not ${selectedRoot}`);
  }
  return selectedRoot;
}
