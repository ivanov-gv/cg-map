import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {pinnedDataRoot} from '../tests/pinned-data.mjs';

// Every editor build uses the package versions pinned by this app unless a caller explicitly overrides a root.

// Returns the data root for this run; an explicitly empty input is a configuration error, not a silent fallback.
export function resolveDataRoot() {
  if ('MAP_DATA_ROOT' in process.env && !process.env.MAP_DATA_ROOT) {
    throw new Error('MAP_DATA_ROOT is set but empty; editor builds must resolve @ivanov-gv/map-data');
  }
  return process.env.MAP_DATA_ROOT ? path.resolve(process.env.MAP_DATA_ROOT) : pinnedDataRoot;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(resolveDataRoot());
