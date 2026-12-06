import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {pinnedCoreRoot} from '../tests/pinned-core.mjs';

// Returns the pinned core root unless a caller selects a candidate package explicitly.
export function resolveCoreRoot() {
  const override = process.env.MAP_CORE_ROOT;
  if ('MAP_CORE_ROOT' in process.env && !override) {
    throw new Error('MAP_CORE_ROOT is set but empty; it must resolve @ivanov-gv/map-core');
  }
  return override ? path.resolve(override) : pinnedCoreRoot;
}

// Loads a module from the same core root whose runtime files the build copies into the artifact.
export function importCoreModule(modulePath, coreRoot = resolveCoreRoot()) {
  return import(pathToFileURL(path.join(coreRoot, modulePath)).href);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(resolveCoreRoot());
