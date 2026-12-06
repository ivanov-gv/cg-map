import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {pinnedDataRoot} from '../tests/pinned-data.mjs';

// Every editor build uses this app's pinned data unless a caller explicitly overrides the root; an empty input is an
// error, and a release refuses a root outside the pin.
export function resolveDataRoot(options = {}) {
  if ('MAP_DATA_ROOT' in process.env && !process.env.MAP_DATA_ROOT) {
    throw new Error('MAP_DATA_ROOT is set but empty; editor builds must resolve @ivanov-gv/map-data');
  }
  const selectedRoot = process.env.MAP_DATA_ROOT ? path.resolve(process.env.MAP_DATA_ROOT) : pinnedDataRoot;
  if (options.release && selectedRoot !== pinnedDataRoot) {
    throw new Error(`A release build must bundle the pinned @ivanov-gv/map-data, not ${selectedRoot}`);
  }
  return selectedRoot;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(resolveDataRoot());
