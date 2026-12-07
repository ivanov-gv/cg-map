// The two viewer cases that need the assembled application: a source bundle must be verified and every installed layer
// must coexist with the published map, and a tampered file must stop startup. Component cases live beside their code.
import {test, expect} from '@playwright/test';
import fileSystem from 'node:fs';
import path from 'node:path';
import {availableLayers, layerIdOfFile} from '../src/layers/shared/editor-layers.js';
import {pinnedContractsRoot} from '../tests/pinned-contracts.mjs';
import {browseStatus, drawChoice, layerButton} from '../tests/e2e/workspace.mjs';

const pinnedRules = JSON.parse(fileSystem.readFileSync(path.join(pinnedContractsRoot, 'editor-layers.json'), 'utf8'));

// Shapes that only frame the map, such as neighbour countries, are drawn and never counted as objects.
const framingCounts = {'land.geojson': 7, 'water.geojson': 1};
const sourceFilenames = manifest => manifest.layers.map(({filename}) => filename);
const layerOfFile = (manifest, filename) =>
  availableLayers(sourceFilenames(manifest)).find(({id}) => id === layerIdOfFile(filename));
const modeStatus = (page, manifest, filename) => {
  const layer = layerOfFile(manifest, filename);
  const isPhone = page.viewportSize().width <= 720;
  // A phone shows the files a layer names for it, not the whole layer.
  const shownFiles = isPhone && layer.phoneFiles ? layer.phoneFiles : layer.files;
  const countOf = sourceFile => {
    const {featureCount} = manifest.layers.find(source => source.filename === sourceFile);
    return featureCount - (framingCounts[sourceFile] ?? 0);
  };
  const objectCount = shownFiles.reduce((total, sourceFile) => total + countOf(sourceFile), 0);
  const isEditable = layer.files.some(sourceFile => pinnedRules.layers[sourceFile].operations.length > 0);
  return `${layer.name} · ${objectCount} objects · ${isEditable ? 'editable' : 'read-only'}`;
};

const fetchSource = async (page, filename) => {
  return page.evaluate(async filename => {
    const url = new URL(`data/editor-bundle/${filename}`, location.href);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return response.json();
  }, filename);
};

test.describe('source viewer', () => {
  // No neighbour shares the click target, so the selection can only be this point.
  const isIsolatedPoint = (feature, features) => {
    const sourcePointSeparationDegrees = 0.0004;
    const [longitude, latitude] = feature.geometry.coordinates;
    return features.every(other => {
      const [otherLongitude, otherLatitude] = other.geometry.coordinates;
      const distanceDegrees = Math.hypot(otherLongitude - longitude, otherLatitude - latitude);
      return other === feature || distanceDegrees > sourcePointSeparationDegrees;
    });
  };

  async function centerSourceMap(page, coordinate, zoom) {
    await page.evaluate(
      ([center, targetZoom]) => window.editorDebug.map.jumpTo({center, zoom: targetZoom}),
      [coordinate, zoom]
    );
    await expect.poll(() => page.evaluate(() => window.editorDebug.map.isMoving())).toBe(false);
  }

  // Measures after scrolling, because selecting a mode can move the map on the stacked phone layout.
  async function clickMapCenter(page, renderedLayer) {
    await expect
      .poll(() =>
        page.evaluate(layer => window.editorDebug.map.queryRenderedFeatures({layers: [layer]}).length, renderedLayer)
      )
      .toBeGreaterThan(0);
    await page.locator('#map').scrollIntoViewIfNeeded();
    const center = await page.evaluate(() => {
      const bounds = window.editorDebug.map.getCanvas().getBoundingClientRect();
      return {x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2};
    });
    await page.mouse.click(center.x, center.y);
  }

  test('real source viewer has every layer of its bundle and selects full source metadata', {tag: '@phone'}, async ({page}) => {
    const scriptErrors = [];
    page.on('pageerror', error => scriptErrors.push(error.message));
    await page.goto('./');
    await expect(page.locator('#status')).toHaveText(browseStatus);
    const manifest = await fetchSource(page, 'manifest.json');
    const layers = availableLayers(sourceFilenames(manifest));
    await expect(page.locator('[data-layer]')).toHaveCount(layers.length);
    await expect(page.locator('[data-source]')).toHaveCount(sourceFilenames(manifest).length);
    for (const layer of layers) {
      await page.getByRole('button', {name: 'Layers', exact: true}).click();
      await layerButton(page, layer.files[0]).click();
      await expect(page.locator('#status')).toHaveText(modeStatus(page, manifest, layer.files[0]));
      await expect(page.locator('[data-layer][aria-pressed="true"]')).toHaveCount(1);
    }
    await page.getByRole('button', {name: 'Layers', exact: true}).click();
    await layerButton(page, 'places.geojson').click();
    await expect(page.locator('#status')).toHaveText(modeStatus(page, manifest, 'places.geojson'));
    const places = await fetchSource(page, 'places.geojson');
    const place = places.features.find(
      feature =>
        feature.properties.name && feature.properties.visibilityLevel === 4 && isIsolatedPoint(feature, places.features)
    );
    expect(place).toBeTruthy();
    await centerSourceMap(page, place.geometry.coordinates, 15);
    await clickMapCenter(page, 'editor-source-point');
    const published = await page.evaluate(placeId => {
      const map = window.editorDebug.map;
      const layers = map.getStyle().layers.filter(layer => layer.source === 'places');
      return {
        zoom: map.getZoom(),
        minZoom: layers.find(layer => layer.id === 'place-icons-4-open').minzoom,
        visible: map.queryRenderedFeatures({layers: layers.map(layer => layer.id)})
          .filter(hit => JSON.parse(hit.properties.activeIds).includes(placeId)).length
      };
    }, place.properties.id);
    expect(published).toEqual({zoom: 15, minZoom: 16, visible: 0});
    await expect(page.locator('#selection-title')).toHaveText(place.properties.name);
    await expect(page.locator('#selection-source')).toContainText('places.geojson · feature');
    await expect(page.locator('#identity')).toContainText('Pinned source SHA-256');
    await expect(page.locator('#properties')).toContainText('visibilityLevel');
    await expect(page.locator('#status')).toContainText('selected');
    await expect
      .poll(() =>
        page.evaluate(
          () => window.editorDebug.map.queryRenderedFeatures({layers: ['editor-source-selection-point']}).length
        )
      )
      .toBeGreaterThan(0);
    await expect(page.locator('.inspector')).toBeVisible();
    await page.getByRole('button', {name: 'Layers', exact: true}).click();
    await layerButton(page, 'transport-stops.geojson').click();
    await expect(page.locator('#status')).toHaveText(modeStatus(page, manifest, 'transport-stops.geojson'));
    const stops = await fetchSource(page, 'transport-stops.geojson');
    const stop = stops.features.find(feature => isIsolatedPoint(feature, stops.features));
    await centerSourceMap(page, stop.geometry.coordinates, 15);
    await clickMapCenter(page, 'editor-source-point');
    await expect(page.locator('#source-id')).toHaveText(`Source feature ID: ${stop.id}`);
    await page.getByRole('button', {name: 'Layers', exact: true}).click();
    await layerButton(page, 'building-labels.geojson').click();
    await expect(page.locator('#properties')).toBeEmpty();
    await expect(page.locator('#source-id')).toBeEmpty();
    await expect(page.locator('.inspector')).toBeHidden();
    await page.getByRole('button', {name: 'Layers', exact: true}).click();
    await layerButton(page, 'buildings.geojson').click();
    await expect(layerButton(page, 'building-labels.geojson')).toHaveAttribute('aria-pressed', 'false');
    const publishedBuildingsFilter = () => page.evaluate(() => window.editorDebug.map.getFilter('buildings') ?? null);
    expect(await publishedBuildingsFilter()).not.toBeNull();
    await page.getByRole('button', {name: 'Layers', exact: true}).click();
    await page.locator('#browse').click();
    expect(await publishedBuildingsFilter()).toBeNull();
    await expect(page.locator('[data-layer][aria-pressed="true"]')).toHaveCount(0);
    await expect(page.locator('#status')).toHaveText(browseStatus);
    // Browse selects nothing and offers no feature tools. Editing.spec covers what happens with pending changes.
    await clickMapCenter(page, 'buildings');
    await expect(page.locator('#selection-title')).toHaveText('Select an object');
    await expect(page.locator('#editor')).toHaveAttribute('hidden', '');
    await expect(drawChoice(page)).toHaveCount(0);
    await expect(page.locator('#undo')).toBeDisabled();
    await expect(page.locator('#redo')).toBeDisabled();
    await expect(page.locator('#error')).toBeHidden();
    // The component case clicks the harness handler; this one must reach app.js's own satellite wiring.
    expect(
      await page.evaluate(() => {
        document.getElementById('satellite').click();
        return {
          pressed: document.getElementById('satellite').getAttribute('aria-pressed'),
          visibility: window.editorDebug.map.getLayoutProperty('satellite-preview', 'visibility')
        };
      })
    ).toEqual({pressed: 'true', visibility: 'visible'});
    expect(scriptErrors).toEqual([]);
  });

  test('source viewer rejects tampered source bytes before enabling modes', async ({page}) => {
    await page.route('**/data/editor-bundle/buildings.geojson', route =>
      route.fulfill({json: {type: 'FeatureCollection', features: []}})
    );
    await page.goto('./');
    await expect(page.locator('#error')).toContainText('Source integrity mismatch: buildings.geojson');
    await expect(page.locator('[data-layer]')).toHaveCount(0);
    await expect(page.locator('#browse')).toBeDisabled();
  });
});
