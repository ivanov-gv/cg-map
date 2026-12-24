// Installs the buildings harness on a page served from the editor's own origin. The page never loads app.js: Playwright
// supplies the document and this module mounts only the buildings, entrance and place components on a small map.
import {appBaseOf, installHarness, sourceEntriesOfFixture} from './harness-support.mjs';
import {pinnedRules} from '../../pinned-rules.mjs';

const harnessPageName = 'buildings-harness.html';
const harnessModuleName = 'buildings-harness-browser.mjs';

function harnessDocument(baseURL, moduleURL) {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="${baseURL}vendor/maplibre-gl.css">
  <style>
    /* The production stylesheet makes hidden win over layout; mirror it here so hidden overlays cannot catch clicks. */
    [hidden] { display: none !important; }
    html, body { margin: 0; width: 1280px; height: 800px; }
    #harness-map { position: absolute; inset: 0; }
    #editor, #mode-bar, #tools-toggle, #tools-panel { position: absolute; z-index: 2; }
    /* The actions belong to the inspector, as in the app, so they cannot cover its Close button. */
    #editor { top: 8px; left: 8px; width: 320px; max-height: 70vh; overflow: auto; background: #fffffb; }
    #mode-bar { bottom: 8px; left: 8px; }
    #tools-panel { top: 8px; left: 360px; padding: 8px; background: #fffffb; }
    #tool-buttons { position: absolute; z-index: 3; top: 8px; right: 8px; }
    #delete-dialog { border: 1px solid #555; }
    #toast {
      position: absolute; z-index: 4; bottom: 24px; left: 50%; transform: translateX(-50%);
      display: flex; align-items: center; gap: 12px; padding: 6px 6px 6px 16px;
      background: #00695c; color: white; border-radius: 12px;
    }
    #toast button { background: transparent; color: white; border: 0; font-weight: 700; }
  </style>
  <script type="module" src="${baseURL}vendor/maplibre-gl-global.mjs"></script>
</head>
<body>
  <div id="harness-map"></div>
  <div id="status">Loading Buildings…</div>
  <div id="editor" class="inspector" hidden>
    <button id="close-inspector">Close</button>
    <form id="property-form"></form>
    <div id="inspector-extras"></div>
    <div id="edit-actions" hidden>
      <div id="edit-problem" hidden></div>
      <button id="apply-edit" type="submit" form="property-form">Apply</button>
      <button id="cancel-edit">Cancel</button>
    </div>
  </div>
  <div id="mode-bar" hidden>
    <span id="mode-title"></span><span id="mode-hint"></span><span id="mode-notice" hidden></span>
    <span id="mode-buttons"></span>
  </div>
  <button id="tools-toggle" aria-expanded="false" aria-controls="tools-panel">Tools</button>
  <div id="tools-panel" hidden><div id="draw-choices"></div></div>
  <div id="edit-facts"></div>
  <div id="selection-kind"></div><div id="selection-title"></div>
  <div id="change-count" hidden></div>
  <div id="map-cross" hidden></div>
  <div id="tool-buttons">
    <button id="tool-move">Move</button><button id="tool-vertices">Edit corners</button><button id="tool-symbol" hidden>Move symbol</button>
    <button id="delete-feature" hidden>Delete</button><button id="leave-note" hidden>Note</button>
  </div>
  <div id="extra-tools"></div>
  <div id="toast" hidden><span id="toast-message"></span><button id="toast-action" hidden></button></div>
  <dialog id="delete-dialog">
    <h2 id="delete-title"></h2><p id="delete-message"></p><div id="delete-options"></div>
    <button id="delete-confirm">Delete</button><button id="delete-cancel">Cancel</button>
  </dialog>
  <script>
    const toolsToggle = document.getElementById('tools-toggle');
    toolsToggle.onclick = () => {
      const isOpen = toolsToggle.getAttribute('aria-expanded') !== 'true';
      toolsToggle.setAttribute('aria-expanded', String(isOpen));
      document.getElementById('tools-panel').hidden = !isOpen;
    };
  </script>
  <script type="module">
    import {mountBuildingsHarness} from '${moduleURL}';
    window.mountBuildingsHarness = mountBuildingsHarness;
  </script>
</body>
</html>`;
}

// One place for every buildings browser test: app modules and the fixture city, but no app.js and no side panel.
export async function openBuildingsHarness(page, appBase) {
  const baseURL = await installHarness(page, {
    appBase,
    pageName: harnessPageName,
    moduleName: harnessModuleName,
    documentOf: harnessDocument,
    mountName: 'mountBuildingsHarness'
  });
  return mountBuildingsHarness(page, baseURL);
}

// A reload keeps the browser's magnet choice and the harness's saved session, as a draft does in the whole app.
export async function remountBuildingsHarness(page, appBase, draft) {
  await page.waitForFunction(() => typeof window.mountBuildingsHarness === 'function');
  return page.evaluate(
    ({sourceEntries, rulesConfig, baseURL, savedDraft}) =>
      window.mountBuildingsHarness({sourceEntries, rulesConfig, appBase: baseURL, draft: savedDraft}),
    {sourceEntries: sourceEntriesOfFixture(), rulesConfig: pinnedRules, baseURL: appBaseOf(appBase), savedDraft: draft}
  );
}

export async function mountBuildingsHarness(page, appBase, draft) {
  await page.evaluate(
    ({sourceEntries, rulesConfig, baseURL, savedDraft}) =>
      window.mountBuildingsHarness({sourceEntries, rulesConfig, appBase: baseURL, draft: savedDraft}),
    {sourceEntries: sourceEntriesOfFixture(), rulesConfig: pinnedRules, baseURL: appBaseOf(appBase), savedDraft: draft}
  );
}
