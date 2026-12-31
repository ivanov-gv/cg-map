// Installs the viewer harness on a page served from the editor's own origin. Each mount starts only the component the
// browser test owns: the source overlay, the workspace panels or the object list. The page never loads app.js, the source
// bundle or the basemap archive; the fixture city stands in for them.
import {pinnedRules} from '../../pinned-rules.mjs';
import {sourceFeature} from '../../session-support.mjs';
import {at} from '../fixture-city.mjs';
import {installHarness, sourceEntriesOfFixture} from './harness-support.mjs';

const harnessPageName = 'viewer-harness.html';
const harnessModuleName = 'viewer-harness-browser.mjs';

// Two more places than the city has: one that core draws only when close, and one apart from the others.
export const quietSquare = at(12, -12);
const extraPlaces = [
  sourceFeature(
    'node/21',
    {kind: 'place', tourism: 'attraction', name: 'Quiet square'},
    {type: 'Point', coordinates: quietSquare}
  ),
  sourceFeature(
    'node/22',
    {kind: 'place', amenity: 'cafe', name: 'Moving cafe'},
    {type: 'Point', coordinates: at(-12, 12)}
  )
];

function sourceEntriesWithExtraPlaces() {
  return sourceEntriesOfFixture().map(([filename, source]) => {
    if (filename !== 'places.geojson') return [filename, source];
    const features = [...source.collection.features, ...extraPlaces];
    return [filename, {...source, collection: {...source.collection, features}}];
  });
}

function harnessDocument(baseURL, moduleURL) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="stylesheet" href="${baseURL}vendor/maplibre-gl.css">
  <link rel="stylesheet" href="${baseURL}style.css">
  <script type="module" src="${baseURL}vendor/maplibre-gl-global.mjs"></script>
</head>
<body>
  <nav class="workspace-toolbar" aria-label="Workspace">
    <button id="current-layer" type="button" data-panel="layers-panel" aria-controls="layers-panel" aria-expanded="false">
      <span class="toolbar-label"><span id="current-layer-prefix" hidden>Layer: </span><span id="current-layer-name">Layers</span></span>
    </button>
    <button type="button" data-panel="tools-panel" aria-controls="tools-panel" aria-expanded="false">Tools</button>
    <button type="button" data-panel="changes-panel" aria-controls="changes-panel" aria-expanded="false">Changes</button>
  </nav>
  <button id="open-inspector" type="button" aria-controls="editor" aria-expanded="false" hidden>Selection</button>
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
    <section id="changes-panel" class="utility-panel" hidden>
      <header class="panel-heading"><h2>Changes</h2><button type="button" data-close-panel>×</button></header>
      <div id="change-list"></div>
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
    <div id="tool-buttons"><button id="tool-move" hidden>Move</button><button id="tool-vertices" hidden>Edit corners</button><button id="tool-symbol" hidden>Move symbol</button></div>
    <span id="extra-tools"></span>
    <form id="property-form"></form>
    <div id="inspector-extras"></div>
    <div id="edit-facts"></div>
    <button id="leave-note" type="button" hidden>Leave a note for the desk</button>
    <button id="delete-feature" type="button" hidden>Delete</button>
    <div id="edit-actions" hidden>
      <p id="edit-problem" role="alert" hidden></p>
      <button id="cancel-edit" type="button">Cancel</button>
      <button id="apply-edit" type="submit" form="property-form">Apply</button>
    </div>
    <div id="lock-reason" hidden></div>
  </section>
  <div id="selection-kind"></div><div id="selection-title">Select an object</div>
  <div id="selection-source"></div><div id="identity"></div>
  <dl id="properties"></dl>
  <details id="selection-details"><summary>Source and notes</summary></details>
  <div id="change-count" hidden></div>
  <div id="mode-bar" hidden><span id="mode-title"></span><span id="mode-hint"></span><span id="mode-notice" hidden></span><span id="mode-buttons"></span></div>
  <div id="map-cross" hidden></div>
  <div id="toast" hidden><span id="toast-message"></span></div>
  <div id="draft-conflict" hidden></div>
  <div id="review-empty"></div><div id="review-problems"></div><div id="review-message"></div>
  <dialog id="export-dialog" hidden></dialog>
  <dialog id="layer-switch-dialog"></dialog>
  <dialog id="delete-dialog">
    <h3 id="delete-title"></h3><p id="delete-message"></p><div id="delete-options"></div>
    <button id="delete-cancel" type="button">Cancel</button><button id="delete-confirm" type="button">Delete</button>
  </dialog>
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

// mount is one of 'overlay', 'workspace', 'objects' or 'selection'. A caller can supply source entries to replace the
// fixture city, and the phone flag decides how the inspector asks for deletion.
export async function openViewerHarness(page, appBase, mount = 'overlay', options = {}) {
  const baseURL = await installHarness(page, {
    appBase,
    pageName: harnessPageName,
    moduleName: harnessModuleName,
    documentOf: harnessDocument,
    mountName: 'mountViewerHarness'
  });
  await page.evaluate(settings => window.mountViewerHarness(settings), {
    sourceEntries: options.sourceEntries ?? sourceEntriesWithExtraPlaces(),
    rulesConfig: pinnedRules,
    appBase: baseURL,
    mount,
    isPhone: options.isPhone ?? false
  });
}
