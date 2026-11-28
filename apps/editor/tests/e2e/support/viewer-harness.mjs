// Installs the viewer harness on a page served from the editor's own origin. Each mount starts only the component the
// browser test owns: the source overlay, the workspace panels or the object list. The page never loads app.js, the
// source bundle or the basemap archive; the fixture city supplies the sources.
import {readFile} from 'node:fs/promises';
import {collectionOf} from '../../../src/source-data/source-records.js';
import {at, fixtureBundle} from '../fixture-city.mjs';
import rules from '../../fixtures/editor-layers.json' with {type: 'json'};

const harnessPageName = 'viewer-harness.html';
const harnessModuleName = 'viewer-harness-browser.mjs';
// Levels need no pinned release: the harness checks the Editor's own reading of the shared visibility contract.
const visibilityConfig = {
  version: 1,
  levels: [
    {level: 1, minZoom: 12},
    {level: 2, minZoom: 14},
    {level: 3, minZoom: 15},
    {level: 4, minZoom: 16},
    {level: 5, minZoom: 17}
  ],
  legacyFallbackLevel: 5
};

function sourceEntriesOfFixture() {
  const {files, manifest} = fixtureBundle();
  const places = JSON.parse(files.get('places.geojson'));
  places.features.push(
    {
      type: 'Feature',
      id: 'node/21',
      properties: {
        id: 'node/21',
        source: 'OpenStreetMap',
        name: 'Quiet square',
        category: 'sights',
        kind: 'square',
        visibilityLevel: 4
      },
      geometry: {type: 'Point', coordinates: at(12, -12)}
    },
    {
      type: 'Feature',
      id: 'node/22',
      properties: {
        id: 'node/22',
        source: 'OpenStreetMap',
        name: 'Moving cafe',
        category: 'food',
        kind: 'cafe',
        visibilityLevel: 3
      },
      geometry: {type: 'Point', coordinates: at(-12, 12)}
    }
  );
  return manifest.layers.map(({filename, sha256, bytes, featureCount}) => {
    const text = filename === 'places.geojson' ? JSON.stringify(places) : files.get(filename);
    return [
      filename,
      {
        metadata: {filename, sha256, bytes, featureCount},
        collection: collectionOf(filename, JSON.parse(text))
      }
    ];
  });
}

// A draft over the fixture city, in the form the Editor resumes from localStorage. The moved shared-location and
// corrupt-level cases name an index and the fields they replace rather than carrying raw storage JSON.
export function draftForFixturePlace(index, after) {
  const {manifest} = fixtureBundle();
  const base = manifest.layers.find(layer => layer.filename === 'places.geojson').sha256;
  const before = sourceEntriesOfFixture().find(([filename]) => filename === 'places.geojson')[1].collection.features[index];
  return {
    version: 1,
    files: {
      'places.geojson': {
        base,
        changes: [
          [String(index), {
            operation: 'modify',
            reference: {featureIndex: index},
            before,
            after: {
              ...before,
              ...after,
              ...(after.properties ? {properties: {...before.properties, ...after.properties}} : {})
            }
          }]
        ],
        history: {undo: [], redo: []}
      }
    }
  };
}

function harnessDocument(baseURL, moduleURL) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="stylesheet" href="${baseURL}vendor/maplibre-gl.css">
  <link rel="stylesheet" href="${baseURL}style.css">
  <script src="${baseURL}vendor/maplibre-gl.js"></script>
</head>
<body>
  <nav class="workspace-toolbar" aria-label="Workspace">
    <button type="button" data-panel="layers-panel" aria-controls="layers-panel" aria-expanded="false">Layers</button>
    <button type="button" data-panel="tools-panel" aria-controls="tools-panel" aria-expanded="false">Tools</button>
    <button type="button" data-panel="changes-panel" aria-controls="changes-panel" aria-expanded="false">Changes</button>
  </nav>
  <button id="open-inspector" type="button" aria-controls="editor" aria-expanded="false" hidden>Selection</button>
  <button id="current-layer" type="button" aria-controls="layers-panel" aria-expanded="false">
    <span id="current-layer-name">Browse</span>
  </button>
  <aside class="dock" aria-label="Workspace panels">
    <section id="layers-panel" class="utility-panel" hidden>
      <header class="panel-heading"><h2>Layers</h2><button type="button" data-close-panel>×</button></header>
      <div id="layer-choices"></div>
      <button id="browse" disabled>Browse · no layer</button>
      <button id="satellite" aria-pressed="false" disabled>Satellite</button>
      <table><tbody id="layers"></tbody></table>
      <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>
    </section>
    <section id="objects-panel" class="utility-panel" aria-labelledby="objects-heading" hidden>
      <header class="panel-heading"><h2 id="objects-heading">Objects in view</h2><button type="button" data-close-panel>×</button></header>
      <p id="objects-status" role="status" tabindex="-1"></p>
      <ul id="objects-list"></ul>
      <button id="objects-previous" type="button">Previous objects</button>
      <button id="objects-next" type="button">Next objects</button>
      <span id="objects-pages" hidden></span>
    </section>
    <section id="tools-panel" class="utility-panel" hidden>
      <header class="panel-heading"><h2>Tools</h2><button type="button" data-close-panel>×</button></header>
      <div id="draw-choices"></div>
      <div id="sketch-choices"></div>
      <button id="open-objects" type="button" disabled>Objects in view</button>
      <button id="edit-guides" type="button" aria-pressed="true" hidden>Edit guides</button>
      <button id="undo" type="button" disabled>Undo</button>
      <button id="redo" type="button" disabled>Redo</button>
    </section>
  </aside>
  <main>
    <div id="map" aria-label="Source layer map"></div>
    <div class="map-status">
      <button id="offline-notice" type="button" hidden>Offline status needs attention</button>
      <button id="draft-notice" type="button" hidden>Saved draft needs attention</button>
      <p id="status" class="attention" role="status" tabindex="-1">Browse</p>
      <p id="error" role="alert" hidden></p>
    </div>
  </main>
  <details class="maplibregl-ctrl-attrib" style="position:absolute;right:0;bottom:0;z-index:2"><summary>© OpenStreetMap contributors</summary></details>
  <section id="editor" class="inspector" hidden>
    <button id="close-inspector" type="button">Close</button>
    <form id="property-form"></form>
    <div id="edit-facts"></div>
    <div id="lock-reason" hidden></div>
  </section>
  <div id="selection-kind"></div><div id="selection-title">Select an object</div>
  <div id="selection-source"></div><div id="identity"></div><div id="source-id"></div>
  <dl id="properties"></dl>
  <div id="change-count" hidden></div>
  <div id="mode-bar" hidden><span id="mode-title"></span><span id="mode-hint"></span><span id="mode-notice" hidden></span></div>
  <div id="map-cross" hidden></div>
  <div id="tool-buttons" hidden><button id="tool-move">Move</button></div>
  <div id="toast" hidden><span id="toast-message"></span></div>
  <div id="draft-conflict" hidden></div>
  <div id="review-empty"></div><div id="review-problems"></div><div id="review-message"></div>
  <dialog id="export-dialog"></dialog>
  <dialog id="layer-switch-dialog"></dialog>
  <script>
    for (const toggle of document.querySelectorAll('[data-panel]')) {
      toggle.onclick = () => {
        const panel = document.getElementById(toggle.dataset.panel);
        const isOpening = panel.hidden;
        for (const other of document.querySelectorAll('.utility-panel')) other.hidden = true;
        panel.hidden = !isOpening;
        for (const other of document.querySelectorAll('[data-panel]')) {
          other.setAttribute('aria-expanded', String(other === toggle && isOpening));
        }
      };
    }
  </script>
  <script type="module">
    import {mountViewerHarness} from '${moduleURL}';
    window.mountViewerHarness = mountViewerHarness;
  </script>
</body>
</html>`;
}

async function installHarness(page, baseURL) {
  const moduleURL = new URL(harnessModuleName, baseURL).href;
  const source = await readFile(new URL('./viewer-harness-browser.mjs', import.meta.url), 'utf8');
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
  await page.waitForFunction(() => typeof window.mountViewerHarness === 'function');
}

function appBaseOf(appBase) {
  return appBase.endsWith('/') ? appBase : `${appBase}/`;
}

// mount is one of 'overlay', 'workspace' or 'objects'. A draft is restored by the source-overlay mount, as it is at
// startup, so a resumed-move case needs no second page load helper.
export async function openViewerHarness(page, appBase, mount = 'overlay', options = {}) {
  const baseURL = appBaseOf(appBase);
  await installHarness(page, baseURL);
  await page.evaluate(
    ({sourceEntries, rulesConfig, visibility, baseURL, mount, draft}) =>
      window.mountViewerHarness({sourceEntries, rulesConfig, visibility, appBase: baseURL, mount, draft}),
    {
      sourceEntries: sourceEntriesOfFixture(),
      rulesConfig: rules,
      visibility: visibilityConfig,
      baseURL,
      mount,
      draft: options.draft ?? null
    }
  );
}
