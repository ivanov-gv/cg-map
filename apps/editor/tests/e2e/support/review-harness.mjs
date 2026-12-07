// Installs the review harness on a page served from the editor's own origin. It mounts only ReviewPanel with a saved
// sketch from the fixture city; the page never loads app.js, the source bundle or a map.
import {at} from '../fixture-city.mjs';
import {installHarness, sourceEntriesOfFixture} from './harness-support.mjs';
import rules from '../../fixtures/editor-layers.json' with {type: 'json'};

export const savedSketch = {
  id: 'local:00000000-0000-4000-8000-000000000001',
  type: 'sketch',
  createdAt: '2026-11-25T14:20:00.000Z',
  author: 'Field',
  layer: 'water',
  what: 'Water',
  note: 'Pond beside the path',
  geometry: {
    type: 'Polygon',
    coordinates: [[at(-2, -4), at(0, -4), at(0, -2), at(-2, -2), at(-2, -4)]]
  }
};

function harnessDocument(baseURL, moduleURL) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <style>
    [hidden] { display: none !important; }
    body { font: 16px sans-serif; margin: 16px; }
    #changes-panel { border: 1px solid #777; padding: 16px; }
  </style>
</head>
<body>
  <section id="changes-panel" aria-label="Changes">
    <h2>Changes</h2>
    <p id="review-empty" hidden>No pending changes</p>
    <h3 id="applied-heading" hidden>Applied</h3>
    <h3 id="field-items-heading" hidden>From the field</h3>
    <ul id="field-items"></ul>
    <div id="review-files"></div>
    <ul id="review-problems"></ul>
    <p id="review-message" role="status" hidden></p>
    <button id="export-changeset" type="button">Export changeset</button>
    <button id="discard-changes" type="button">Discard changes</button>
    <input id="import-changeset" type="file">
    <dialog id="export-dialog">
      <label>Author <input id="changeset-author"></label>
      <label>Reason <input id="changeset-reason"></label>
      <p id="export-dialog-error" role="alert" hidden></p>
      <button id="confirm-export" type="button">Confirm</button>
      <button id="cancel-export" type="button">Cancel</button>
    </dialog>
  </section>
  <p id="chosen-item" role="status"></p>
  <script type="module">
    import {mountReviewHarness} from '${moduleURL}';
    window.mountReviewHarness = mountReviewHarness;
  </script>
</body>
</html>`;
}

// One place for every review browser test: the real component and the fixture city's sources, but no application shell.
export async function openReviewHarness(page, appBase) {
  const baseURL = await installHarness(page, {
    appBase,
    pageName: 'review-harness.html',
    moduleName: 'review-harness-browser.mjs',
    mountName: 'mountReviewHarness',
    documentOf: harnessDocument
  });
  // The saved-sketch harness still uses its own v2 rule fixture.
  const reviewSources = sourceEntriesOfFixture().filter(([filename]) => Object.hasOwn(rules.layers, filename));
  await page.evaluate(
    ({sourceEntries, rulesConfig, baseURL, sketch}) =>
      window.mountReviewHarness({sourceEntries, rulesConfig, appBase: baseURL, sketch}),
    {sourceEntries: reviewSources, rulesConfig: rules, baseURL, sketch: savedSketch}
  );
}
