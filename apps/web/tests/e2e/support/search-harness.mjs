// Installs the search harness on a page served from Web's own origin. The page never loads app.js: Playwright supplies
// a small document and this module mounts only the search DOM and the app's search modules, with a fake map camera.
import {readFile} from 'node:fs/promises';

const harnessPageName = 'search-harness.html';
const harnessModuleName = 'search-harness-browser.mjs';

function harnessDocument(baseURL, moduleURL) {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Search component</title>
  <style>
    [hidden] { display: none !important; }
    html, body { margin: 0; padding: 8px; font: 16px system-ui, sans-serif; }
    #search { width: min(360px, 90vw); padding: 8px; }
    #clear-search { margin-left: 8px; }
    #results { margin-top: 12px; }
    .result { display: block; width: min(360px, 90vw); text-align: left; margin: 4px 0; padding: 6px; }
    #card { margin-top: 12px; border: 1px solid #888; padding: 8px; }
  </style>
  <script type="module">
    import {installSearchHarness} from '${moduleURL}';
    window.installSearchHarness = installSearchHarness;
  </script>
</head>
<body>
  <input id="search" aria-label="Search" autocomplete="off">
  <button id="clear-search" type="button">Clear</button>
  <div id="results"></div>
  <div id="card" hidden><span id="card-title"></span><button id="card-close" type="button">Close</button></div>
  <div id="position-badge" data-state="off"></div>
  <div id="position-status"></div>
</body>
</html>`;
}

function appBaseOf(appBase) {
  return appBase.endsWith('/') ? appBase : `${appBase}/`;
}

// One harness for every search browser test: app search modules, the real result-list renderer, a small DOM and no app.js.
export async function openSearchHarness(page, appBase) {
  const baseURL = appBaseOf(appBase);
  const moduleURL = new URL(harnessModuleName, baseURL).href;
  const source = await readFile(new URL('./search-harness-browser.mjs', import.meta.url), 'utf8');
  await page.route(moduleURL, route =>
    route.fulfill({contentType: 'text/javascript', body: source.replaceAll('__APP_BASE__', baseURL)})
  );
  const pageURL = new URL(harnessPageName, baseURL).href;
  await page.route(pageURL, route =>
    route.fulfill({contentType: 'text/html', body: harnessDocument(baseURL, moduleURL)})
  );
  await page.goto(pageURL);
  await page.waitForFunction(() => typeof window.installSearchHarness === 'function');
}
