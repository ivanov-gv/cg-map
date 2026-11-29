// Shared installation for component browser harnesses: one served origin, one fixture source bundle, one routed page.
// Each harness owns its document and browser-side mount; this module only does the parts every harness repeats.
import {readFile} from 'node:fs/promises';
import {collectionOf} from '../../../src/source-data/source-records.js';
import {fixtureBundle} from '../fixture-city.mjs';

export function appBaseOf(appBase) {
  return appBase.endsWith('/') ? appBase : `${appBase}/`;
}

// Every file of the fixture city as source entries the editor components accept, with matching pinned metadata.
export function sourceEntriesOfFixture() {
  const {files, manifest} = fixtureBundle();
  return manifest.layers.map(({filename, sha256, bytes, featureCount}) => [
    filename,
    {metadata: {filename, sha256, bytes, featureCount}, collection: collectionOf(filename, JSON.parse(files.get(filename)))}
  ]);
}

export async function installHarness(page, {appBase, pageName, moduleName, documentOf, mountName}) {
  const baseURL = appBaseOf(appBase);
  const moduleURL = new URL(moduleName, baseURL).href;
  const source = await readFile(new URL(`./${moduleName}`, import.meta.url), 'utf8');
  await page.route(moduleURL, route => route.fulfill({
    contentType: 'text/javascript',
    body: source.replaceAll('__APP_BASE__', baseURL)
  }));
  const pageURL = new URL(pageName, baseURL).href;
  await page.route(pageURL, route => route.fulfill({
    contentType: 'text/html',
    body: documentOf(baseURL, moduleURL)
  }));
  await page.goto(pageURL);
  await page.waitForFunction(name => typeof window[name] === 'function', mountName);
  return baseURL;
}
