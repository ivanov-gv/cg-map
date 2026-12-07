// Steps every component harness repeats: serve a small document from the editor's own origin, serve the browser-side
// harness module with the served root substituted, and wait for its mount function to be available.
import {readFile} from 'node:fs/promises';
import {collectionOf} from '../../../src/source-data/source-records.js';
import {canonicalEditableFilenames} from '../../../src/data-client/editing-rules.js';
import {fixtureBundle} from '../fixture-city.mjs';

export function appBaseOf(appBase) {
  return appBase.endsWith('/') ? appBase : `${appBase}/`;
}

// The fixture city is the app's own source content, not a repository data checkout.
export function sourceEntriesOfFixture() {
  const {files, manifest} = fixtureBundle();
  const metadataByFilename = new Map(manifest.layers.map(layer => [layer.filename, layer]));
  return canonicalEditableFilenames.map(filename => {
    const source = collectionOf(filename, JSON.parse(files.get(filename)));
    const collection = {...source, features: [...source.features]};
    const metadata = metadataByFilename.get(filename);
    return [filename, {metadata, collection}];
  });
}

// documentOf receives the served root and the module URL, as each component's document needs different controls.
// The served root is returned so a harness can pass it on to the mounted component.
export async function installHarness(page, {appBase, pageName, moduleName, mountName, documentOf}) {
  const baseURL = appBaseOf(appBase);
  const moduleURL = new URL(moduleName, baseURL).href;
  const source = await readFile(new URL(moduleName, import.meta.url), 'utf8');
  page.on('console', message => {
    if (message.type() === 'error') {
      const {url, lineNumber, columnNumber} = message.location();
      console.error(`${pageName}: ${message.text()} (${url}:${lineNumber}:${columnNumber})`);
    }
  });
  page.on('pageerror', error => console.error(`${pageName}: ${error.stack ?? error.message}`));
  page.on('requestfailed', request => console.error(`${pageName}: ${request.url()} ${request.failure()?.errorText}`));
  page.on('response', response => {
    if (response.status() >= 400) console.error(`${pageName}: HTTP ${response.status()} ${response.url()}`);
  });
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
