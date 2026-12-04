// Integration consumers must use the same pinned core as the Web artifact until Web migrates to canonical map-core.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {pinnedCoreRoot} from '../apps/web/tests/pinned-core.mjs';

export function coreModuleURL(filename) {
  return pathToFileURL(path.join(pinnedCoreRoot, 'src', filename)).href;
}
