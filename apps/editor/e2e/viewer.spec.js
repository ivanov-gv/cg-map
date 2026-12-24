// The viewer cases that need the assembled application: a source bundle must be verified and every layer must coexist
// with the published map, what the map itself draws must be selectable, and a tampered file must stop startup. Component
// cases live beside their code.
import {test, expect} from '@playwright/test';
import {interiorPoint} from '../src/geometry/interior-point.js';
import {editorLayers, layerEntries} from '../src/layers/shared/editor-layers.js';
import {objectTypeOf} from '../src/layers/shared/object-types.js';
import {collectionOf} from '../src/source-data/source-records.js';
import {sourceFiles} from '../src/source-data/source-bundle.js';
import {readPinnedSource} from '../tests/pinned-data.mjs';
import {browseStatus, drawChoice, layerButton, openTools} from '../tests/e2e/workspace.mjs';

const featuresByFile = new Map(
  sourceFiles.map(filename => [filename, collectionOf(filename, JSON.parse(readPinnedSource(filename))).features])
);
const entriesOf = filename => featuresByFile.get(filename).map(feature => ({filename, feature}));
const featuresOfType = (filename, type) =>
  featuresByFile.get(filename).filter(feature => objectTypeOf(filename, feature) === type);

// Every layer can be edited. On a phone some offer fewer objects.
const layerStatus = (page, layer) => {
  const isPhone = page.viewportSize().width <= 720;
  return `${layer.name} · ${layerEntries(layer, entriesOf, isPhone).length} objects · editable`;
};

const chooseLayer = async (page, layerId) => {
  await page.getByRole('button', {name: 'Layers', exact: true}).click();
  await layerButton(page, layerId).click();
  await expect(page.locator('#status')).toHaveText(layerStatus(page, editorLayers.find(({id}) => id === layerId)));
};

test.describe('source viewer', () => {
  // No neighbour shares the click target, so the selection can only be this point.
  const isIsolatedPoint = (feature, features) => {
    const sourcePointSeparationDegrees = 0.0004;
    const [longitude, latitude] = feature.geometry.coordinates;
    return features.every(other => {
      if (other.geometry.type !== 'Point') return true;
      const [otherLongitude, otherLatitude] = other.geometry.coordinates;
      const distanceDegrees = Math.hypot(otherLongitude - longitude, otherLatitude - latitude);
      return other === feature || distanceDegrees > sourcePointSeparationDegrees;
    });
  };

  const middleOf = ({geometry: {coordinates: [start, end]}}) => [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2];

  // A short street with nothing but itself around its middle, so that a tap there can only mean this one.
  const roadApart = roads => {
    const clearDegrees = 0.0003;
    const isFar = ([longitude, latitude], line) => {
      const longitudes = line.map(point => point[0]);
      const latitudes = line.map(point => point[1]);
      return (
        Math.min(...longitudes) > longitude + clearDegrees || Math.max(...longitudes) < longitude - clearDegrees ||
        Math.min(...latitudes) > latitude + clearDegrees || Math.max(...latitudes) < latitude - clearDegrees
      );
    };
    return roads.find(road => {
      const {coordinates} = road.geometry;
      if (road.properties.kind !== 'residential' || coordinates.length !== 2) return false;
      return roads.every(other => other === road || isFar(middleOf(road), other.geometry.coordinates));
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

  test('real source viewer has every layer and selects full source metadata', {tag: '@phone'}, async ({page}) => {
    const scriptErrors = [];
    page.on('pageerror', error => scriptErrors.push(error.message));
    await page.goto('./');
    await expect(page.locator('#status')).toHaveText(browseStatus);
    await expect(page.locator('[data-layer]')).toHaveCount(editorLayers.length);
    await expect(page.locator('[data-source]')).toHaveCount(sourceFiles.length);
    for (const layer of editorLayers) {
      await chooseLayer(page, layer.id);
      await expect(page.locator('[data-layer][aria-pressed="true"]')).toHaveCount(1);
    }
    await chooseLayer(page, 'places');
    const places = featuresByFile.get('places.geojson');
    const isolatedOfType = type =>
      featuresOfType('places.geojson', type).find(
        place => place.geometry.type === 'Point' && place.properties.name && isIsolatedPoint(place, places)
      );
    const place = isolatedOfType('place');
    await centerSourceMap(page, place.geometry.coordinates, 17);
    await clickMapCenter(page, 'editor-source-point');
    await expect(page.locator('#selection-title')).toHaveText(place.properties.name);
    await expect(page.locator('#selection-source')).toHaveText(`places.geojson · ${place.properties.entityId}`);
    await expect(page.locator('#identity')).toContainText('Pinned source SHA-256');
    await expect(page.locator('#properties')).toContainText('entityId');
    await expect(page.locator('#properties')).toContainText('sourceMemberships');
    await expect(page.locator('#status')).toContainText('selected');
    await expect
      .poll(() =>
        page.evaluate(
          () => window.editorDebug.map.queryRenderedFeatures({layers: ['editor-source-selection-point']}).length
        )
      )
      .toBeGreaterThan(0);
    await expect(page.locator('.inspector')).toBeVisible();
    await chooseLayer(page, 'stops');
    const stop = isolatedOfType('stop');
    await centerSourceMap(page, stop.geometry.coordinates, 15);
    await clickMapCenter(page, 'editor-source-point');
    await expect(page.locator('#properties')).toContainText(stop.properties.entityId);
    await chooseLayer(page, 'addresses');
    await expect(page.locator('[data-source="buildings.geojson"]')).toHaveAttribute('aria-current', 'true');
    const [address] = featuresOfType('buildings.geojson', 'address');
    await centerSourceMap(page, address.geometry.coordinates, 17);
    await clickMapCenter(page, 'editor-source-point');
    await expect(page.locator('#selection-source')).toHaveText(`buildings.geojson · ${address.properties.entityId}`);
    await expect(page.locator('#properties')).toContainText('buildingEntityId');
    await expect(page.locator('#properties')).toContainText('addr:housenumber');
    await page.getByRole('button', {name: 'Layers', exact: true}).click();
    await page.locator('#browse').click();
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

  // Without the guides only what the published map draws is left to tap, and it must lead to the exact source object.
  test('a tap on the map itself selects the object that it draws there', {tag: '@phone'}, async ({page}) => {
    await page.goto('./');
    await expect(page.locator('#status')).toHaveText(browseStatus);
    const tapDrawn = async (coordinate, renderedLayer) => {
      await centerSourceMap(page, coordinate, 18);
      await clickMapCenter(page, renderedLayer);
    };
    await chooseLayer(page, 'buildings');
    await openTools(page);
    await page.locator('#edit-guides').click();
    // On a phone the panel lies over the middle of the map.
    await page.getByRole('button', {name: 'Tools', exact: true}).click();
    const building = featuresOfType('buildings.geojson', 'building').find(
      ({geometry, properties}) => geometry.type === 'Polygon' && properties.name
    );
    await tapDrawn(interiorPoint(building.geometry.coordinates), 'buildings');
    await expect(page.locator('#selection-source')).toHaveText(`buildings.geojson · ${building.properties.entityId}`);
    await chooseLayer(page, 'roads');
    const road = roadApart(featuresOfType('roads.geojson', 'road'));
    await tapDrawn(middleOf(road), 'minor-roads');
    await expect(page.locator('#selection-source')).toHaveText(`roads.geojson · ${road.properties.entityId}`);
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
