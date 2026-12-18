import {test, expect} from '@playwright/test';
import {selectableLayerIds} from '@ivanov-gv/map-core';

const selectedFeatures = [
  {
    coordinates: [19.258, 42.4441],
    entityId: 'way/777242277',
    text: 'way/777242277',
    alsoHitEntityId: 'way/28466013',
    notHighlightedEntityId: 'way/28466013'
  },
  {
    coordinates: [19.261007, 42.4579857],
    entityId: 'relation/11525414',
    text: 'Morača · relation/11525414',
    alsoHitEntityId: 'way/114672498',
    scenario: 'river-area'
  },
  {
    coordinates: [19.134686, 42.25881],
    entityId: 'relation/11525414',
    text: 'Morača · relation/11525414',
    scenario: 'river-line'
  },
  {
    coordinates: [19.256456, 42.432571],
    entityId: 'local:3adfad6f-3128-57a9-9abc-621a5f7ac448',
    text: 'Bulevar Crnogorskih serdara · local:3adfad6f-3128-57a9-9abc-621a5f7ac448',
    alsoHitEntityId: 'way/1028505376',
    scenario: 'street'
  },
  {
    coordinates: [19.259003, 42.442768],
    entityId: 'way/1148607640',
    text: 'way/1148607640',
    alsoHitEntityId: 'way/28130532',
    notHighlightedEntityId: 'way/28130532'
  },
  {
    coordinates: [19.2623706, 42.4340432],
    entityId: 'node/12222399801',
    text: 'Prirodnjački Muzej Crne Gore · node/12222399801',
    zoom: 16
  }
];
const selectedEntityIds = new Set(selectedFeatures.map(({entityId}) => entityId));
const conceptOverlayCoordinates = [19.259, 42.442];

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
    await page.locator('#parking-symbol').click();
    await expect.poll(() => page.evaluate(() => {
      const map = window.coreDemoDebug.map;
      const placeLayerIds = map.getStyle().layers
        .filter(layer => layer.id.startsWith('place-icons-'))
        .map(layer => layer.id);
      const center = map.project(map.getCenter());
      const centerFeatures = map.queryRenderedFeatures(center, {layers: placeLayerIds});
      return centerFeatures.some(feature => feature.properties?.icon === 'place-parking');
    })).toBe(true);
    await page.locator('#street').click();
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
      if (feature.notHighlightedEntityId) {
        await expect.poll(() => page.evaluate(isEntityHighlighted, feature.notHighlightedEntityId)).toBe(false);
      }
      if (feature.scenario === 'street') {
        await expect.poll(() => page.evaluate(isEntityHighlighted, feature.alsoHitEntityId)).toBe(true);
      }
      if (feature.scenario === 'river-area') {
        const riverHighlight = await page.evaluate(({coordinates, entityId}) => {
          const map = window.coreDemoDebug.map;
          const layers = map.getStyle().layers;
          const highlightLayerIds = layers
            .filter(layer => layer.metadata?.drawingGroup === 'entity-highlight')
            .map(layer => layer.id);
          const highlightFeatures = map.queryRenderedFeatures(map.project(coordinates), {layers: highlightLayerIds});
          const riverCasingIndex = layers.findIndex(layer => layer.id === 'entity-highlight-river-line');
          const waterIndex = layers.findIndex(layer => layer.id === 'water');
          return {
            geometryTypes: highlightFeatures.map(feature => feature.geometry.type),
            hasSelectedRiverFilter: JSON.stringify(map.getFilter('entity-highlight-river-line')).includes(entityId),
            isCasingBeforeWater: riverCasingIndex === waterIndex - 1
          };
        }, {coordinates: feature.coordinates, entityId: feature.entityId});
        expect(riverHighlight.geometryTypes).not.toContain('LineString');
        expect(riverHighlight.hasSelectedRiverFilter).toBe(true);
        expect(riverHighlight.isCasingBeforeWater).toBe(true);
        await selectConceptOverlay(page);
        await expect(page.locator('#selection')).toHaveText('Concept overlay selected');
        await expect.poll(() => page.evaluate(isEntityHighlighted, feature.entityId)).toBe(false);
      }
      if (feature.scenario === 'river-line') {
        await expect.poll(() => page.evaluate(entityId => {
          const map = window.coreDemoDebug.map;
          return map.queryRenderedFeatures({layers: ['entity-highlight-river-line']})
            .some(renderedFeature => renderedFeature.properties?.entityId === entityId);
        }, feature.entityId)).toBe(true);
        await selectConceptOverlay(page);
        await expect(page.locator('#selection')).toHaveText('Concept overlay selected');
        await expect.poll(() => page.evaluate(isEntityHighlighted, feature.entityId)).toBe(false);
      }
      if (feature.entityId === 'node/12222399801') {
        for (let zoom = 0; zoom <= 22; zoom += 1) {
          await page.evaluate(async ({coordinates, zoom}) => {
            const map = window.coreDemoDebug.map;
            map.jumpTo({center: coordinates, zoom});
            map.triggerRepaint();
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          }, {coordinates: feature.coordinates, zoom});
          await expect.poll(() => page.evaluate(selectedMarkerRingCount, feature.entityId)).toBe(1);
        }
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
