import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import virtualMachine from 'node:vm';

// Execute the actual browser bundles, rather than trusting package typings or mocks.
const context = {console, setTimeout, clearTimeout, TextEncoder, TextDecoder, performance};
for (const file of ['pmtiles.js']) {
  const bundleURL = new URL(import.meta.resolve(`@ivanov-gv/map-core/assets/vendor/${file}`));
  virtualMachine.runInNewContext(fileSystem.readFileSync(bundleURL, 'utf8'), context, {filename: file});
}

test('MapLibre modules and worker are shipped before the application modules', () => {
  const index = fileSystem.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const file of ['maplibre-gl.mjs', 'maplibre-gl-worker.mjs', 'maplibre-gl-global.mjs', 'maplibre-gl.css']) {
    const assetURL = new URL(import.meta.resolve(`@ivanov-gv/map-core/assets/vendor/${file}`));
    assert.ok(fileSystem.existsSync(assetURL), `${file} must be present in the pinned map-core package`);
  }
  assert.match(
    index,
    /<script type="module" src="vendor\/maplibre-gl-global\.mjs"><\/script>\s*<script src="vendor\/pmtiles\.js"><\/script>\s*<script type="module" src="app\.js"><\/script>/
  );
});

test('every PMTiles entry point used by the application exists in the shipped bundle', () => {
  const source = ['app.js', 'offline/offline.js']
    .map(filename =>
      fileSystem.readFileSync(new URL('../../../dist/web/' + filename, import.meta.url), 'utf8')
    )
    .join('\n');
  for (const match of source.matchAll(/\bpmtiles\.([A-Za-z_$][\w$]*)/g)) {
    assert.equal(
      typeof context.pmtiles?.[match[1]],
      'function',
      `pmtiles.${match[1]} is unavailable in the shipped bundle`
    );
  }
});
