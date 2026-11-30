// Installs the relief preview harness on a page served from the editor's own origin. Playwright supplies the document
// and this module mounts only the preview component, with map-core's published contour and summit layers underneath.
import {readFile} from 'node:fs/promises';

const harnessPageName = 'relief-preview-harness.html';
const harnessModuleName = 'relief-preview-harness-browser.mjs';

function harnessDocument(baseURL, moduleURL) {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="${baseURL}vendor/maplibre-gl.css">
  <style>
    html, body { margin: 0; width: 1280px; height: 800px; }
    #harness-map { position: absolute; inset: 0; }
  </style>
  <script src="${baseURL}vendor/maplibre-gl.js"></script>
</head>
<body>
  <div id="harness-map"></div>
  <script type="module">
    import {mountReliefPreviewHarness} from '${moduleURL}';
    window.mountReliefPreviewHarness = mountReliefPreviewHarness;
  </script>
</body>
</html>`;
}

async function installHarness(page, baseURL) {
  const moduleURL = new URL(harnessModuleName, baseURL).href;
  const source = await readFile(new URL('./relief-preview-harness-browser.mjs', import.meta.url), 'utf8');
  await page.route(moduleURL, route => route.fulfill({
    contentType: 'text/javascript',
    body: source.replaceAll('__APP_BASE__', baseURL)
  }));
  const pageURL = new URL(harnessPageName, baseURL).href;
  await page.route(pageURL, route => route.fulfill({
    contentType: 'text/html',
    body: harnessDocument(baseURL, moduleURL)
  }));
  await page.goto(pageURL);
  await page.waitForFunction(() => typeof window.mountReliefPreviewHarness === 'function');
}

function appBaseOf(appBase) {
  return appBase.endsWith('/') ? appBase : `${appBase}/`;
}

// One place for every relief preview browser test: the editor's own components, but no app.js and no side panel.
export async function openReliefPreviewHarness(page, appBase, features) {
  const baseURL = appBaseOf(appBase);
  await installHarness(page, baseURL);
  await page.evaluate(
    async ({workingFeatures, servedFrom}) => {
      await window.mountReliefPreviewHarness({appBase: servedFrom, features: workingFeatures});
    },
    {workingFeatures: features, servedFrom: baseURL}
  );
}
