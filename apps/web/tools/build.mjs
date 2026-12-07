import fileSystem from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {importCoreModule, resolveCoreRoot} from './core-root.mjs';
import {resolveContractsRoot} from './contracts-root.mjs';
import {resolveDataRoot} from './data-root.mjs';
import {copyWebMapData} from './data-client/build-map-data.mjs';
import {copyRuntimeSource, findRuntimeModules} from './runtime-modules.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const output = path.join(root, 'dist/web');
const source = path.join(root, 'apps/web/src');
const publishedCorePackage = '@ivanov-gv/map-core';
const publishedCoreSourcePrefix = `${publishedCorePackage}/src/`;
// Import specifiers, not every quoted string: a module's sibling path and an asset URL must keep their own meaning.
const publishedCoreImportPattern = /(\b(?:import|export)\s+(?:[^;'"]*?\s+from\s*)?)(['"])(@ivanov-gv\/map-core(?:\/src\/[^'"]*)?)\2/g;

// Browsers cannot resolve the published package name, so each import becomes relative to its own artifact depth.
function relocatePublishedCoreImports(sourceText, corePrefix) {
  return sourceText.replace(publishedCoreImportPattern, (_match, beforeSpecifier, quote, specifier) => {
    const relativeSpecifier =
      specifier === publishedCorePackage
        ? `${corePrefix}/index.js`
        : `${corePrefix}/${specifier.slice(publishedCoreSourcePrefix.length)}`;
    return `${beforeSpecifier}${quote}${relativeSpecifier}${quote}`;
  });
}
// Every build uses the pins this app declares; WEB_RELEASE refuses a substituted root.
const releaseBuild = process.env.WEB_RELEASE === '1';
const coreRoot = resolveCoreRoot({release: releaseBuild});
const {copyMapCore, copyRuntimeAssets} = await importCoreModule('tools/assemble.mjs', coreRoot);
const dataRoot = resolveDataRoot({release: releaseBuild});
const contractsRoot = resolveContractsRoot({release: releaseBuild});
fileSystem.rmSync(output, {recursive: true, force: true});
fileSystem.cpSync(path.join(root, 'apps/web/public'), output, {recursive: true});
copyRuntimeSource(source, output);
copyMapCore(output);
copyRuntimeAssets(output);
await copyWebMapData({
  outputDirectory: output,
  dataRoot,
  contractsRoot
});
const coreDirectory = path.join(output, 'map-core');
for (const modulePath of findRuntimeModules(source)) {
  const destination = path.join(output, modulePath);
  const relativeCore = path.relative(path.dirname(destination), coreDirectory).split(path.sep).join('/');
  const corePrefix = relativeCore.startsWith('.') ? relativeCore : `./${relativeCore}`;
  // A package name has no browser meaning; each published import must reach the core copy at this module's depth.
  const relocated = relocatePublishedCoreImports(fileSystem.readFileSync(destination, 'utf8'), corePrefix);
  fileSystem.writeFileSync(destination, relocated);
}
fileSystem.writeFileSync(path.join(output, '.nojekyll'), '');
execFileSync(process.execPath, [path.join(root, 'apps/web/tools/finalize.mjs')], {
  cwd: root,
  stdio: 'inherit'
});
console.log(`Built deployable web artifact: dist/web/ (core from ${coreRoot})`);
