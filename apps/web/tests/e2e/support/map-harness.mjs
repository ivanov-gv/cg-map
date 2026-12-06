// Installs the map harness on a page served from Web's own origin. The page never loads app.js: Playwright supplies
// a small document and this module mounts the map DOM and the app's modules on a real MapLibre map.
import {readFile} from 'node:fs/promises';

const harnessPageName = 'map-harness.html';
const harnessModuleName = 'map-harness-browser.mjs';
const installerName = 'installMapHarness';

function harnessDocument(moduleURL, appDocument) {
  // Keep vendor scripts (maplibre-gl.js, pmtiles.js) but remove app.js and other module scripts
  const withoutAppScripts = appDocument
    .replace(/<script\b[^>]*src="[^"]*app\.js"[^>]*>[\s\S]*?<\/script>/g, '')
    .replace(/<script\b[^>]*type="module"[^>]*>[\s\S]*?<\/script>/g, '');
  const installer = `<script type="module">
    import {${installerName}} from '${moduleURL}';
    window.${installerName} = ${installerName};
  </script>`;
  return withoutAppScripts.replace('</head>', `${installer}</head>`);
}

function appBaseOf(appBase) {
  return appBase.endsWith('/') ? appBase : `${appBase}/`;
}

// One harness for every map attribution browser test: real markup, styles and map modules, no app.js.
export async function openMapHarness(page, appBase, options = {}) {
  const baseURL = appBaseOf(appBase);
  const moduleURL = new URL(harnessModuleName, baseURL).href;
  const source = await readFile(new URL(`./${harnessModuleName}`, import.meta.url), 'utf8');
  await page.route(moduleURL, route =>
    route.fulfill({contentType: 'text/javascript', body: source.replaceAll('__APP_BASE__', baseURL)})
  );
  const appDocument = await readFile(new URL('../../../../../dist/web/index.html', import.meta.url), 'utf8');
  const pageURL = new URL(harnessPageName, baseURL).href;
  await page.route(pageURL, route =>
    route.fulfill({contentType: 'text/html', body: harnessDocument(moduleURL, appDocument)})
  );
  await page.goto(pageURL);
  await page.waitForFunction(name => typeof window[name] === 'function', installerName);
  await page.evaluate(({name, values}) => window[name](values), {name: installerName, values: options});
}