import {test, expect} from '@playwright/test';
import {selectableLayerIds} from '@ivanov-gv/map-core';

// The two canonical samples are resolved by the data policy and installed away from the default view.
const visibilitySamples = [
  {
    buttonId: 'kind-band',
    center: [19.56, 42.11],
    markerId: 'local:7c9e6679-7425-4f5d-9e8b-8f1b0d3a2c41',
    name: 'Kind-band sample',
    zoom: 14
  },
  {
    buttonId: 'override-band',
    center: [19.58, 42.11],
    markerId: 'local:2f8b1c4d-6a7e-4b3f-8c2d-5e9a0f1b7d63',
    name: 'Override-band sample',
    zoom: 16
  }
];

const selectedFeatures = [
  {
    coordinates: [19.261, 42.441],
    entityId: 'way/300',
    text: 'Fixture cafe · way/300',
    alsoHitEntityId: 'way/301'
  },
  {
    coordinates: [19.267, 42.442],
    entityId: 'derived:fixture-river',
    text: 'Fixture River · derived:fixture-river'
  },
  {
    coordinates: [19.257, 42.442],
    entityId: 'way/301',
    text: 'Fixture park · way/301'
  },
  {
    coordinates: [19.2525, 42.4325],
    entityId: 'derived:fixture-street',
    text: 'Fixture Street · derived:fixture-street',
    zoom: 14
  },
  {
    coordinates: [19.25, 42.43],
    entityId: 'node/100',
    text: 'Old cafe · node/100'
  }
];
const selectedEntityIds = new Set(selectedFeatures.map(({entityId}) => entityId));
const conceptOverlayCoordinates = [19.259, 42.442];
const riverLineCoordinates = [19.255, 42.44];

async function selectFeature(page, {coordinates, entityId, alsoHitEntityId, zoom = 16}, hitLayerIds) {
  await page.evaluate(
    ({coordinate, zoom}) => new Promise(resolve => {
      const map = window.coreDemoDebug.map;
      map.once('idle', resolve);
      map.jumpTo({center: coordinate, zoom});
    }),
    {coordinate: coordinates, zoom}
  );
  await expect.poll(() => page.evaluate(({coordinates, entityId, alsoHitEntityId, hitLayerIds}) => {
    const map = window.coreDemoDebug.map;
    const projectedPoint = map.project(coordinates);
    const renderedFeatures = map.queryRenderedFeatures(projectedPoint, {layers: hitLayerIds});
    const hitEntityIds = renderedFeatures.flatMap(feature => {
      const properties = feature.properties ?? {};
      const activeIds = properties.activeIds ? JSON.parse(properties.activeIds) : [];
      return [properties.entityId, properties.riverEntityId, properties.streetEntityId, ...activeIds].filter(Boolean);
    });
    return hitEntityIds.includes(entityId) && (!alsoHitEntityId || hitEntityIds.includes(alsoHitEntityId));
  }, {coordinates, entityId, alsoHitEntityId, hitLayerIds})).toBe(true);
  await page.evaluate(coordinate => {
    const map = window.coreDemoDebug.map;
    map.fire('click', {point: map.project(coordinate)});
  }, coordinates);
}

async function selectConceptOverlay(page) {
  await page.evaluate(
    coordinates => new Promise(resolve => {
      const map = window.coreDemoDebug.map;
      map.once('idle', () => {
        map.fire('click', {point: map.project(coordinates)});
        resolve();
      });
      map.jumpTo({center: coordinates, zoom: 16});
    }),
    conceptOverlayCoordinates
  );
}

function isEntityHighlighted(entityId) {
  const map = window.coreDemoDebug.map;
  const highlightLayerIds = map
    .getStyle()
    .layers.filter(layer => layer.id.startsWith('entity-highlight-'))
    .map(layer => layer.id);
  const highlightedFeatures = map.queryRenderedFeatures({layers: highlightLayerIds});
  return highlightedFeatures.some(feature => {
    const properties = feature.properties ?? {};
    const activeIds = properties.activeIds ? JSON.parse(properties.activeIds) : [];
    return properties.entityId === entityId ||
      properties.riverEntityId === entityId ||
      properties.streetEntityId === entityId ||
      activeIds.includes(entityId);
  });
}

// Returns the selected road parts so the street highlight can be verified without relying on pixel geometry.
function highlightedEntityIds() {
  const map = window.coreDemoDebug.map;
  const highlightLayerIds = map
    .getStyle()
    .layers.filter(layer => layer.id.startsWith('entity-highlight-'))
    .map(layer => layer.id);
  return map
    .queryRenderedFeatures({layers: highlightLayerIds})
    .map(feature => feature.properties?.entityId)
    .filter(Boolean);
}

// One selected marker ring stays visible even when its icon is outside its visibility band.
function selectedMarkerRingCount(markerId) {
  const map = window.coreDemoDebug.map;
  const markerRingLayerIds = map
    .getStyle()
    .layers.filter(layer =>
      layer.id.startsWith('entity-highlight-') &&
      layer.source === 'places' &&
      layer.type === 'circle'
    )
    .map(layer => layer.id);
  return map
    .queryRenderedFeatures({layers: markerRingLayerIds})
    .filter(feature => feature.properties?.markerKey === markerId).length;
}

// Checks that a sample renders at its resolved zoom threshold and not one zoom level below it.
async function checkVisibilitySampleBand(page, sample) {
  const layerIds = await page.evaluate(() =>
    window.coreDemoDebug.map
      .getStyle()
      .layers.filter(layer => layer.id.startsWith('place-icons-'))
      .map(layer => layer.id)
  );
  expect(layerIds.length).toBeGreaterThan(0);
  const isSampleRendered = () =>
    page.evaluate(
      ({layerIds, markerId}) =>
        window.coreDemoDebug.map
          .queryRenderedFeatures({layers: layerIds})
          .some(feature => feature.properties.markerKey === markerId),
      {layerIds, markerId: sample.markerId}
    );
  await page.evaluate(
    buttonId =>
      new Promise(resolve => {
        const map = window.coreDemoDebug.map;
        map.once('idle', resolve);
        document.getElementById(buttonId).click();
      }),
    sample.buttonId
  );
  await expect.poll(() => page.evaluate(() => window.coreDemoDebug.map.getZoom())).toBe(sample.zoom);
  const isCentered = await page.evaluate(center => {
    const mapCenter = window.coreDemoDebug.map.getCenter();
    return Math.abs(mapCenter.lng - center[0]) < 0.001 && Math.abs(mapCenter.lat - center[1]) < 0.001;
  }, sample.center);
  expect(isCentered).toBe(true);
  await expect.poll(isSampleRendered).toBe(true);
  await page.evaluate(center => {
    const map = window.coreDemoDebug.map;
    map.fire('click', {point: map.project(center)});
  }, sample.center);
  await expect(page.locator('#selection')).toHaveText(`${sample.name} · ${sample.markerId}`);
  await expect.poll(() => page.evaluate(selectedMarkerRingCount, sample.markerId)).toBe(1);
  await page.evaluate(
    zoom =>
      new Promise(resolve => {
        const map = window.coreDemoDebug.map;
        map.once('idle', resolve);
        map.jumpTo({zoom});
      }),
    sample.zoom - 1
  );
  await expect.poll(isSampleRendered).toBe(false);
  await expect.poll(() => page.evaluate(selectedMarkerRingCount, sample.markerId)).toBe(1);
}

// Exercises each shared capability through the public map-core entry only.
test.describe('core concepts', () => {
  test('core concept controls exercise camera, POIs, projection, overlays, states, selection, satellite and teardown', async ({
    page
  }) => {
    const scriptErrors = [];
    page.on('pageerror', error => scriptErrors.push(error.message));
    await page.goto('./');
    await expect(page.locator('#status')).toHaveText('Ready · core imports only');
    await expect(page.locator('#error')).toBeHidden();
    await expect(page.locator('.maplibregl-canvas')).toHaveCount(1);
    await page.evaluate(() => {
      window.originalConceptMap = window.coreDemoDebug.map;
    });
    await page.locator('#overview').click();
    await expect(page.locator('#camera')).toHaveText('Zoom 12.0');
    await page.locator('#street').click();
    await expect(page.locator('#camera')).toHaveText('Zoom 16.0');
    await expect.poll(() => page.locator('#pois').textContent()).toMatch(/[1-9]\d* visible markers/);
    const originalCoordinate = await page.locator('#coordinate').textContent();
    await page.locator('#shift').click();
    await expect(page.locator('#coordinate')).not.toHaveText(originalCoordinate);
    const coordinate = (await page.locator('#coordinate').textContent()).split(', ').map(Number);
    await page.locator('#map').scrollIntoViewIfNeeded();
    const point = await page.evaluate(coordinates => {
      const map = window.coreDemoDebug.map;
      const projected = map.project(coordinates);
      const bounds = map.getCanvas().getBoundingClientRect();
      return {x: projected.x + bounds.left, y: projected.y + bounds.top};
    }, coordinate);
    await page.mouse.click(point.x, point.y);
    await expect(page.locator('#selection')).toHaveText('Concept overlay selected');
    await expect
      .poll(() =>
        page.evaluate(
          () => window.coreDemoDebug.map.queryRenderedFeatures({layers: ['concept-selection-point']}).length
        )
      )
      .toBeGreaterThan(0);
    await page.locator('#clear-selection').click();
    await expect(page.locator('#selection')).toHaveText('Nothing selected');
    await page.locator('#replace').click();
    await expect(page.locator('#geometry')).toHaveText('Polygon');
    await page.locator('#overlay-toggle').click();
    await expect(page.locator('#overlay-toggle')).toHaveAttribute('aria-pressed', 'false');
    await expect
      .poll(() =>
        page.evaluate(() => window.coreDemoDebug.map.queryRenderedFeatures({layers: ['concept-fill']}).length)
      )
      .toBe(0);
    await page.locator('#overlay-toggle').click();
    await expect
      .poll(() =>
        page.evaluate(() => window.coreDemoDebug.map.queryRenderedFeatures({layers: ['concept-fill']}).length)
      )
      .toBeGreaterThan(0);
    await page.locator('#overlay-editable').click();
    await expect(page.locator('#overlay-editable')).toHaveAttribute('aria-pressed', 'true');
    expect(
      await page.evaluate(() => window.coreDemoDebug.map.getPaintProperty('concept-line', 'line-width'))
    ).toBe(1.5);
    await page.locator('#satellite').click();
    await expect(page.locator('#satellite')).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => window.coreDemoDebug.map === window.originalConceptMap)).toBe(true);
    await page.locator('#recreate').click();
    await expect(page.locator('#recreate')).toBeEnabled();
    expect(await page.evaluate(() => window.coreDemoDebug.map === window.originalConceptMap)).toBe(false);
    await expect(page.locator('.maplibregl-canvas')).toHaveCount(1);
    await expect(page.locator('#geometry')).toHaveText('Point');
    await expect(page.locator('#satellite')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#overlay-editable')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#zoom-bands')).toContainText('Kind rule · museum: level 2 · zoom 14');
    await expect(page.locator('#zoom-bands')).toContainText('visibilityOverride · 4: level 4 · zoom 16');
    for (const sample of visibilitySamples) {
      await checkVisibilitySampleBand(page, sample);
    }
    await expect(page.locator('#error')).toBeHidden();
    expect(scriptErrors).toEqual([]);
  });

  test('selecting entities shows their owner and highlight, while an overlay clears it', async ({page}) => {
    await page.goto('./');
    await expect(page.locator('#status')).toHaveText('Ready · core imports only');
    await expect(page.locator('.maplibregl-canvas')).toHaveCount(1);
    const hitLayerIds = await page.evaluate(selectableIds => {
      const map = window.coreDemoDebug.map;
      const layers = map.getStyle().layers;
      const placeLayerIds = layers.filter(layer => layer.id.startsWith('place-icons-')).map(layer => layer.id);
      const basemapLayerIds = layers.filter(layer => selectableIds.includes(layer.id)).map(layer => layer.id);
      return [...placeLayerIds, ...basemapLayerIds];
    }, selectableLayerIds([]));
    expect(hitLayerIds).toEqual(expect.arrayContaining(['bridge-decks', 'bridge-deck-edges']));
    for (const feature of selectedFeatures) {
      await selectFeature(page, feature, hitLayerIds);
      await expect(page.locator('#selection')).toHaveText(feature.text);
      await expect.poll(() => page.evaluate(isEntityHighlighted, feature.entityId)).toBe(true);
      if (feature.alsoHitEntityId) {
        await expect.poll(() => page.evaluate(isEntityHighlighted, feature.alsoHitEntityId)).toBe(false);
      }
      if (feature.entityId === 'derived:fixture-street') {
        await expect.poll(() => page.evaluate(highlightedEntityIds)).toContain('way/501');
        expect(await page.evaluate(highlightedEntityIds)).not.toContain('way/502');
      }
      if (feature.entityId === 'derived:fixture-river') {
        await page.evaluate(
          coordinates => new Promise(resolve => {
            const map = window.coreDemoDebug.map;
            map.once('idle', resolve);
            map.jumpTo({center: coordinates, zoom: 16});
          }),
          riverLineCoordinates
        );
        const riverHighlight = await page.evaluate(entityId => {
          const map = window.coreDemoDebug.map;
          const layers = map.getStyle().layers;
          const highlightLayerIds = layers
            .filter(layer => layer.metadata?.drawingGroup === 'entity-highlight')
            .map(layer => layer.id);
          const riverCasingIndex = layers.findIndex(layer => layer.id === 'entity-highlight-river-line');
          const waterIndex = layers.findIndex(layer => layer.id === 'water');
          return {
            geometryTypes: map.queryRenderedFeatures({layers: highlightLayerIds}).map(feature => feature.geometry.type),
            hasSelectedRiverFilter: JSON.stringify(map.getFilter('entity-highlight-river-line')).includes(entityId),
            isCasingBeforeWater: riverCasingIndex === waterIndex - 1
          };
        }, feature.entityId);
        expect(riverHighlight.geometryTypes).not.toContain('LineString');
        expect(riverHighlight.hasSelectedRiverFilter).toBe(true);
        expect(riverHighlight.isCasingBeforeWater).toBe(true);
        await selectConceptOverlay(page);
        await expect(page.locator('#selection')).toHaveText('Concept overlay selected');
        await expect.poll(() => page.evaluate(isEntityHighlighted, feature.entityId)).toBe(false);
      }
    }
    await page.locator('#clear-selection').click();
    await expect(page.locator('#selection')).toHaveText('Nothing selected');
    for (const entityId of selectedEntityIds) {
      await expect.poll(() => page.evaluate(isEntityHighlighted, entityId)).toBe(false);
    }
  });

  test('core concept app can retry after a failed map startup without a reload', async ({page}) => {
    await page.goto('./');
    await expect(page.locator('#status')).toHaveText('Ready · core imports only');
    await page.evaluate(() => {
      const workingMap = window.maplibregl.Map;
      window.maplibregl.Map = function () {
        window.maplibregl.Map = workingMap;
        throw new Error('Simulated startup failure');
      };
    });
    await page.locator('#recreate').click();
    await expect(page.locator('#error')).toHaveText('Simulated startup failure');
    await expect(page.locator('#recreate')).toBeEnabled();
    await expect(page.locator('#reset')).toBeDisabled();
    await page.locator('#recreate').click();
    await expect(page.locator('#status')).toHaveText('Ready · core imports only');
    await expect(page.locator('#error')).toBeHidden();
    await expect(page.locator('.maplibregl-canvas')).toHaveCount(1);
  });

  test('core concept app marks zoom bands unavailable when the policy cannot load', async ({page}) => {
    await page.route('**/data/place-visibility-policy.json', route =>
      route.fulfill({status: 500, contentType: 'text/plain', body: 'Simulated policy failure'})
    );
    await page.goto('./');
    await expect(page.locator('#error')).toContainText('HTTP 500');
    await expect(page.locator('#status')).toHaveText('Map needs attention');
    await expect(page.locator('#zoom-bands')).toHaveText('Zoom bands unavailable');
  });
});
