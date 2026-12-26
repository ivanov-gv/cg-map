import {test, expect} from '@playwright/test';
import {readPinnedBusStopView, readPinnedSource} from '../pinned-data.mjs';
import {
  camera,
  closeCard,
  closeMenu,
  expectToHold,
  openMenu,
  pinnedEntityById,
  ready,
  routeTestPlaces,
  stubRouting,
  mapIdle,
  settled,
  tapRenderedPlace
} from './helpers.mjs';
import {nearbyPlaces} from './support/search-fixtures.mjs';
import {liveStreamURL, stubLiveStream} from './support/live-stream-fixtures.mjs';
import {stubRoadProvider} from './support/routing-harness.mjs';
import {entityIdsInFeature} from './support/map-feature-properties.mjs';

const SLOW_TILES_MILLISECONDS = 60000;
const OUTSIDE_FOCUS_ZONE_OFFSET_RATIO = 0.4;
const placeIconTestScene = {center: [19.2627, 42.4411], zoom: 16, bearing: 0, pitch: 0};

async function placeIdsRenderedAtCurrentCamera(page) {
  return page.evaluate(() => {
    const {map, selectableLayers} = window.kompasDebug;
    const layers = [...selectableLayers, 'search-place', 'search-result-places'];
    const placeIds = map.queryRenderedFeatures({layers}).flatMap(feature => {
      try {
        const activeIds = feature.properties.activeIds ?? '[]';
        return typeof activeIds === 'string' ? JSON.parse(activeIds) : activeIds;
      } catch {
        return feature.properties.entityId ? [feature.properties.entityId] : [];
      }
    });
    return [...new Set(placeIds)].sort();
  });
}

async function loadPlaceIconTestScene(page) {
  await page.evaluate(scene => {
    const map = window.kompasDebug.map;
    map.jumpTo(scene);
    map.triggerRepaint();
  }, placeIconTestScene);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.areTilesLoaded())).toBe(true);
}

async function renderedPlaceIdsAtTestScene(page) {
  await loadPlaceIconTestScene(page);
  await mapIdle(page);
  return placeIdsRenderedAtCurrentCamera(page);
}

async function expectRenderedPlaceIdsAtTestScene(page, expectedPlaceIds) {
  await loadPlaceIconTestScene(page);
  await expect.poll(() => placeIdsRenderedAtCurrentCamera(page)).toEqual(expectedPlaceIds);
}

async function expectSettledPlaceIdsAtTestScene(page, expectedPlaceIds) {
  await expectRenderedPlaceIdsAtTestScene(page, expectedPlaceIds);
  await mapIdle(page);
  expect(await placeIdsRenderedAtCurrentCamera(page)).toEqual(expectedPlaceIds);
}

async function tapBusStopPlaceSymbol(page, coordinates, id) {
  await closeMenu(page);
  await page.evaluate(scene => window.kompasDebug.map.jumpTo(scene), placeIconTestScene);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.areTilesLoaded())).toBe(true);
  await mapIdle(page);
  const renderedFeatures = await page.evaluate(({stopCoordinates}) => {
    const map = window.kompasDebug.map;
    const screenPoint = map.project(stopCoordinates);
    const bounds = map.getCanvas().getBoundingClientRect();
    return {
      properties: map
        .queryRenderedFeatures({layers: window.kompasDebug.selectableLayers})
        .map(feature => feature.properties),
      point: {x: bounds.left + screenPoint.x, y: bounds.top + screenPoint.y}
    };
  }, {stopCoordinates: coordinates});
  const hasPlaceSymbol = renderedFeatures.properties.some(featureProperties =>
    entityIdsInFeature(featureProperties).includes(id)
  );
  const point = hasPlaceSymbol ? renderedFeatures.point : null;
  expect(point).not.toBeNull();
  await page.mouse.click(point.x, point.y);
}

async function hasRenderedStopSearchMarker(page, entityId) {
  const featureProperties = await page.evaluate(() =>
    window.kompasDebug.map
      .queryRenderedFeatures({layers: ['search-place', 'search-result-places']})
      .map(feature => feature.properties)
  );
  return featureProperties.some(properties => entityIdsInFeature(properties).includes(entityId));
}

async function panStopOutsideFocusZone(page, coordinates) {
  await page.evaluate(({stopCoordinates, offsetRatio}) => {
    const {area, isInFocusZone} = window.kompasDebug.focusZone;
    const map = window.kompasDebug.map;
    const centerX = (area.left + area.right) / 2;
    const centerY = (area.top + area.bottom) / 2;
    const horizontalOffset = (area.right - area.left) * offsetRatio;
    const verticalOffset = (area.bottom - area.top) * offsetRatio;
    const candidatePoints = [
      {x: centerX, y: centerY + verticalOffset},
      {x: centerX, y: centerY - verticalOffset},
      {x: centerX + horizontalOffset, y: centerY},
      {x: centerX - horizontalOffset, y: centerY}
    ];
    const desiredPoint = candidatePoints.find(({x, y}) => {
      const isCoveredByObstacle = area.obstacles.some(
        ({left, right, top, bottom}) => x >= left && x <= right && y >= top && y <= bottom
      );
      return !isCoveredByObstacle && !isInFocusZone({x, y});
    });
    if (!desiredPoint) throw new Error('No free map point is outside the focus zone.');
    const stopPoint = map.project(stopCoordinates);
    const {width, height} = map.getCanvas().getBoundingClientRect();
    const newCenter = map.unproject([
      width / 2 + stopPoint.x - desiredPoint.x,
      height / 2 + stopPoint.y - desiredPoint.y
    ]);
    map.jumpTo({center: newCenter.toArray()});
  }, {stopCoordinates: coordinates, offsetRatio: OUTSIDE_FOCUS_ZONE_OFFSET_RATIO});
  await mapIdle(page);
  await expect
    .poll(() =>
      page.evaluate(stopCoordinates => {
        const {isInFocusZone} = window.kompasDebug.focusZone;
        return isInFocusZone(window.kompasDebug.map.project(stopCoordinates));
      }, coordinates)
    )
    .toBe(false);
}

test.beforeEach(({page}) => stubRouting(page));

test('transport and satellite toggles do not move the camera; transport pauses offline', async ({
  page,
  context
}) => {
  let watchRequests = 0;
  await stubLiveStream(
    page,
    {
      vehicles: {
        vehicles: [
          {
            id: 'vehicle-6a',
            line: '6A',
            positions: [{longitude: 19.26, latitude: 42.44, directionDegrees: 90}]
          }
        ]
      }
    },
    () => watchRequests++
  );
  await ready(page);
  expect(watchRequests).toBe(0);
  const busStopIds = [...pinnedEntityById().values()]
    .filter(entity => entity.facts?.highway === 'bus_stop')
    .map(entity => entity.entityId);
  const allPlaceIds = await renderedPlaceIdsAtTestScene(page);
  const expectedPlaceIds = allPlaceIds.filter(id => !busStopIds.includes(id));
  expect(expectedPlaceIds.length).toBeGreaterThan(0);
  expect(expectedPlaceIds.length).toBeLessThan(allPlaceIds.length);
  const expectedCamera = {center: [19.2, 42.9], zoom: 9, bearing: 31, pitch: 24};
  await page.evaluate(camera => window.kompasDebug.map.jumpTo(camera), expectedCamera);
  await settled(page);
  const readCameraState = () =>
    page.evaluate(() => {
      const map = window.kompasDebug.map;
      return {
        center: map.getCenter().toArray(),
        zoom: map.getZoom(),
        bearing: map.getBearing(),
        pitch: map.getPitch()
      };
    });
  expect(await readCameraState()).toEqual(expectedCamera);

  const map = await page.evaluateHandle(() => window.kompasDebug.map);
  await openMenu(page);
  await page.getByRole('button', {name: 'Transport', exact: true}).click();
  const transportToggle = page.locator('#transport-toggle');
  const satelliteToggle = page.locator('#satellite-toggle');
  await expect(transportToggle).toHaveAttribute('aria-pressed', 'true');
  await settled(page);
  expect(await readCameraState()).toEqual(expectedCamera);
  await expectSettledPlaceIdsAtTestScene(page, expectedPlaceIds);
  await expect
    .poll(() =>
      page.evaluate(() => window.kompasDebug.map.getSource('transport').serialize().data.features.length)
    )
    .toBe(1);
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.kompasDebug.map
          .queryRenderedFeatures({layers: ['transport-buses']})
          .map(feature => feature.properties.line)
      )
    )
    .toEqual(['6A']);
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.kompasDebug.map
          .queryRenderedFeatures({layers: ['transport-bus-directions']})
          .map(feature => feature.properties.bearing)
      )
    )
    .toEqual([90]);
  expect(
    await page.evaluate(() =>
      window.kompasDebug.map
        .getStyle()
        .layers.slice(-4)
        .map(layer => layer.id)
    )
  ).toEqual(['transport-buses', 'transport-selected-bus', 'transport-routes', 'transport-bus-directions']);
  expect(watchRequests).toBeGreaterThan(0);
  // Static hosts use the bundled archive and the live stream.
  expect(
    await page.evaluate(() => [
      window.kompasDebug.dataMode,
      window.kompasDebug.map.getStyle().sources.basemap.url.startsWith('pmtiles://')
    ])
  ).toEqual(['mock', true]);
  expect(await page.evaluate(original => original === window.kompasDebug.map, map)).toBe(true);
  // The camera is still at the test scene from the previous render check.
  expect(await placeIdsRenderedAtCurrentCamera(page)).toEqual(expectedPlaceIds);
  await openMenu(page);
  await page.evaluate(camera => window.kompasDebug.map.jumpTo(camera), expectedCamera);
  await settled(page);
  const cameraBeforeSatelliteEnable = await readCameraState();
  expect(cameraBeforeSatelliteEnable).toEqual(expectedCamera);
  await satelliteToggle.click();
  await expect(satelliteToggle).toHaveAttribute('aria-pressed', 'true');
  await settled(page);
  expect(await readCameraState()).toEqual(cameraBeforeSatelliteEnable);
  await expect
    .poll(() => page.evaluate(() => window.kompasDebug.map.getLayoutProperty('satellite-preview', 'visibility')))
    .toBe('visible');
  await expect(transportToggle).toHaveAttribute('aria-pressed', 'true');
  const cameraBeforeSatelliteDisable = await readCameraState();
  await satelliteToggle.click();
  await expect(satelliteToggle).toHaveAttribute('aria-pressed', 'false');
  await settled(page);
  expect(await readCameraState()).toEqual(cameraBeforeSatelliteDisable);
  await expect
    .poll(() => page.evaluate(() => window.kompasDebug.map.getLayoutProperty('satellite-preview', 'visibility')))
    .toBe('none');
  await expectSettledPlaceIdsAtTestScene(page, expectedPlaceIds);
  await context.setOffline(true);
  await expect
    .poll(() =>
      page.evaluate(() => window.kompasDebug.map.getSource('transport').serialize().data.features.length)
    )
    .toBe(0);
  await openMenu(page);
  await page.evaluate(camera => window.kompasDebug.map.jumpTo(camera), expectedCamera);
  await settled(page);
  const cameraBeforeTransportDisable = await readCameraState();
  expect(cameraBeforeTransportDisable).toEqual(expectedCamera);
  await transportToggle.click();
  await expect(page.locator('#transport-info')).toBeHidden();
  await expect(transportToggle).toHaveAttribute('aria-pressed', 'false');
  await settled(page);
  expect(await readCameraState()).toEqual(cameraBeforeTransportDisable);
  await expectRenderedPlaceIdsAtTestScene(page, allPlaceIds);
});

test('a bus stop opens the stop card wherever it is found and shows once with Transport on', async ({page}) => {
  const stop = readPinnedBusStopView().features.find(feature => feature.properties.entityId === 'epodgorica:129');
  await ready(page);

  const search = page.locator('#search');
  await search.fill(stop.properties.name);
  const stopResult = page.locator(`.result[data-id="${stop.properties.entityId}"]`);
  await expect(stopResult).toBeVisible();
  await stopResult.click();
  await expect
    .poll(() => page.evaluate(() => window.kompasDebug.selected))
    .toBe(stop.properties.entityId);
  await expect(page.locator('#place-category')).toHaveText('Bus stop');
  await expect(page.locator('#place-name')).toHaveText(stop.properties.name);
  await expect(page.locator('#place-source')).toContainText('Stop: ePodgorica snapshot');
  await expect(page.locator('#place-source')).toContainText('Live positions: ePodgorica.');
  await closeCard(page);

  await tapBusStopPlaceSymbol(page, stop.geometry.coordinates, stop.properties.entityId);
  await expect
    .poll(() => page.evaluate(() => window.kompasDebug.selected))
    .toBe(stop.properties.entityId);
  await expect(page.locator('#place-category')).toHaveText('Bus stop');
  await expect(page.locator('#place-name')).toHaveText(stop.properties.name);
  expect(await page.evaluate(() => window.kompasDebug.map.getZoom())).toBe(16);
  await closeCard(page);

  const readCameraState = () =>
    page.evaluate(() => {
      const map = window.kompasDebug.map;
      return {
        center: map.getCenter().toArray(),
        zoom: map.getZoom(),
        bearing: map.getBearing(),
        pitch: map.getPitch()
      };
    });
  await search.fill('');
  await search.fill(stop.properties.name);
  await settled(page);
  await expect.poll(() => hasRenderedStopSearchMarker(page, stop.properties.entityId)).toBe(true);
  const cameraBeforeTransport = await readCameraState();
  await openMenu(page);
  await page.getByRole('button', {name: 'Transport', exact: true}).click();
  await expect(page.locator('#transport-toggle')).toHaveAttribute('aria-pressed', 'true');
  await settled(page);
  await expectToHold(async () => expect(await readCameraState()).toEqual(cameraBeforeTransport));
  await closeMenu(page);
  await expect
    .poll(() =>
      page.evaluate(id =>
        window.kompasDebug.map
          .queryRenderedFeatures({layers: ['transport-stops']})
          .some(feature => feature.properties.entityId === id), stop.properties.entityId)
    )
    .toBe(true);
  const renderedPlaceIds = await renderedPlaceIdsAtTestScene(page);
  expect(renderedPlaceIds).not.toContain(stop.properties.entityId);
  await expect.poll(() => hasRenderedStopSearchMarker(page, stop.properties.entityId)).toBe(false);
});

test('stop snapshot renders and selects independently of live bus availability @phone', async ({page}) => {
  const stop = readPinnedBusStopView().features.find(feature => feature.properties.name === 'Ul. 13. jula (B)');
  await page.route(liveStreamURL, route => {
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': 'content-type'
        }
      });
    }
    return route.fulfill({status: 503, headers: {'Access-Control-Allow-Origin': '*'}});
  });
  await ready(page);
  expect(
    await page.evaluate(() => window.kompasDebug.map.getLayoutProperty('transport-stops', 'visibility'))
  ).toBe('none');
  await openMenu(page);
  await page.getByRole('button', {name: 'Transport', exact: true}).click();
  await closeMenu(page);
  await page.evaluate(coordinates => window.kompasDebug.map.jumpTo({center: coordinates, zoom: 17}), stop.geometry.coordinates);
  await expect
    .poll(() =>
      page.evaluate(() => window.kompasDebug.map.queryRenderedFeatures({layers: ['transport-stops']}).length)
    )
    .toBeGreaterThan(0);
  const point = await page.evaluate(coordinates => {
    const map = window.kompasDebug.map;
    const screenPoint = map.project(coordinates);
    const box = map.getCanvas().getBoundingClientRect();
    return {x: box.left + screenPoint.x, y: box.top + screenPoint.y};
  }, stop.geometry.coordinates);
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('#place-card')).toContainText('Ul. 13. jula (B)');
  await expect
    .poll(() => page.evaluate(() => window.kompasDebug.map.getFilter('transport-selected-stop')))
    .toEqual(['==', ['get', 'entityId'], stop.properties.entityId]);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.selected)).toBe(stop.properties.entityId);
  await settled(page);
  const lineChip = page.locator('.line-chip').filter({hasText: '1B'});
  const lineRows = page.locator('#place-details [data-line-number]:visible');
  const allLineCount = await lineRows.count();
  const stopLineNumbers = await lineRows.evaluateAll(rows => rows.map(row => row.dataset.lineNumber));
  const expectedStopLineNumbers = [...new Set(stopLineNumbers)].sort();
  const renderedLineNumberState = () =>
    page.evaluate(() => {
      const features = window.kompasDebug.map
        .queryRenderedFeatures({layers: ['transport-selected-line-numbers']})
        .map(({properties}) => properties);
      return {
        lineNumbers: [...new Set(features.map(({number}) => number))].sort(),
        zoomBands: [...new Set(features.map(({zoomBand}) => zoomBand))].sort((firstBand, secondBand) => firstBand - secondBand)
      };
    });
  expect(allLineCount).toBeGreaterThan(1);
  await expect.poll(renderedLineNumberState).toEqual({lineNumbers: expectedStopLineNumbers, zoomBands: [17]});
  const countSelectedLines = () =>
    page.evaluate(() => {
      const features = window.kompasDebug.map.queryRenderedFeatures({layers: ['transport-selected-line']});
      return new Set(features.map(feature => feature.properties.lineEntityId)).size;
    });
  const allSelectedLineCount = await countSelectedLines();
  expect(allSelectedLineCount).toBeGreaterThan(1);
  await panStopOutsideFocusZone(page, stop.geometry.coordinates);
  const readCameraState = () =>
    page.evaluate(() => {
      const map = window.kompasDebug.map;
      return {
        center: map.getCenter().toArray(),
        zoom: map.getZoom(),
        bearing: map.getBearing(),
        pitch: map.getPitch()
      };
    });
  const cameraBeforeLineSelection = await readCameraState();
  await expect(lineChip).toHaveAttribute('aria-pressed', 'false');
  await lineChip.click();
  await expect(lineChip).toHaveAttribute('aria-pressed', 'true');
  await expect(lineChip).toHaveAttribute('aria-label', 'Show all lines');
  await expect(lineChip).toBeFocused();
  await expect(page.locator('#place-category')).toHaveText('Bus stop');
  await expect(lineRows).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.selected)).toBe(stop.properties.entityId);
  await expect.poll(countSelectedLines).toBe(1);
  const selectedLineNumbers = await lineRows.evaluateAll(rows => rows.map(row => row.dataset.lineNumber));
  // Desktop fixes its card height, so exercise the card ResizeObserver after the toggle.
  await page.evaluate(() => {
    if (window.kompasDebug.deviceClass !== 'desktop') return;
    const card = document.getElementById('place-card');
    card.style.height = `${card.getBoundingClientRect().height - 1}px`;
  });
  await settled(page);
  expect(await readCameraState()).toEqual(cameraBeforeLineSelection);
  await page.evaluate(() => window.kompasDebug.map.setZoom(18));
  await expect.poll(renderedLineNumberState).toEqual({lineNumbers: selectedLineNumbers, zoomBands: [18]});
  await page.evaluate(() => window.kompasDebug.map.setZoom(17));
  await expect.poll(renderedLineNumberState).toEqual({lineNumbers: selectedLineNumbers, zoomBands: [17]});
  await settled(page);
  expect(await readCameraState()).toEqual(cameraBeforeLineSelection);
  await lineChip.click();
  await expect(lineChip).toHaveAttribute('aria-pressed', 'false');
  await expect(lineRows).toHaveCount(allLineCount);
  await expect.poll(countSelectedLines).toBe(allSelectedLineCount);
  await settled(page);
  expect(await readCameraState()).toEqual(cameraBeforeLineSelection);
  await lineChip.click();
  await expect(lineChip).toHaveAttribute('aria-pressed', 'true');
  await closeCard(page);
  await expect(page.locator('#place-card')).toBeHidden();
  await panStopOutsideFocusZone(page, stop.geometry.coordinates);
  const cameraBeforeFreshSelection = await readCameraState();
  const stopScreenPointAfterPan = await page.evaluate(coordinates => {
    const map = window.kompasDebug.map;
    const screenPoint = map.project(coordinates);
    const box = map.getCanvas().getBoundingClientRect();
    return {x: box.left + screenPoint.x, y: box.top + screenPoint.y};
  }, stop.geometry.coordinates);
  await page.mouse.click(stopScreenPointAfterPan.x, stopScreenPointAfterPan.y);
  await expect(page.locator('#place-category')).toHaveText('Bus stop');
  await expect(lineChip).toHaveAttribute('aria-pressed', 'false');
  await expect(lineRows).toHaveCount(allLineCount);
  await settled(page);
  expect(await readCameraState()).not.toEqual(cameraBeforeFreshSelection);
  await expect
    .poll(() =>
      page.evaluate(coordinates => {
        const {isInFocusZone} = window.kompasDebug.focusZone;
        return isInFocusZone(window.kompasDebug.map.project(coordinates));
      }, stop.geometry.coordinates)
    )
    .toBe(true);
  await openMenu(page);
  await page.getByRole('button', {name: 'Transport', exact: true}).click();
  await expect(page.locator('#place-card')).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.kompasDebug.selected)).toBeNull();
  expect(
    await page.evaluate(() => window.kompasDebug.map.getLayoutProperty('transport-stops', 'visibility'))
  ).toBe('none');
});

test('a selected stop shows only its live buses while Transport is off @phone', async ({page}) => {
  const stop = readPinnedBusStopView().features.find(feature => feature.properties.name === 'Ul. 13. jula (B)');
  const [longitude, latitude] = stop.geometry.coordinates;
  const stopLineNumbers = ['1B', '6', '9', '10', '19', '23'].sort();
  await stubLiveStream(page, {
    vehicles: {
      vehicles: [
        {
          id: 'bus-1b',
          line: '1B',
          positions: [{longitude: longitude + 0.0008, latitude: latitude + 0.0008, directionDegrees: 90}]
        },
        {
          id: 'bus-6',
          line: '6',
          positions: [{longitude: longitude - 0.0008, latitude: latitude - 0.0008, directionDegrees: 180}]
        },
        {
          id: 'bus-99',
          line: '99',
          positions: [{longitude, latitude, directionDegrees: 270}]
        }
      ]
    }
  });
  await ready(page);

  const search = page.locator('#search');
  await search.fill(stop.properties.name);
  await page.locator(`.result[data-id="${stop.properties.entityId}"]`).click();
  await expect(page.locator('#place-name')).toHaveText(stop.properties.name);
  await settled(page);
  const readCameraState = () =>
    page.evaluate(() => {
      const map = window.kompasDebug.map;
      return {
        center: map.getCenter().toArray(),
        zoom: map.getZoom(),
        bearing: map.getBearing(),
        pitch: map.getPitch()
      };
    });
  const cameraAfterSelection = await readCameraState();
  const readVehicleLines = () => page.evaluate(() => {
    const sourceData = window.kompasDebug.map.getSource('transport').serialize().data;
    return sourceData.features.map(({properties}) => properties.line).sort();
  });
  const readSelectedLineNumbers = () => page.evaluate(() => {
    const sourceData = window.kompasDebug.map.getSource('transport-selected-line').serialize().data;
    return [...new Set(sourceData.features.map(({properties}) => properties.number))].sort();
  });
  const readRenderedBusAndDirectionLines = () =>
    page.evaluate(() => {
      const map = window.kompasDebug.map;
      return {
        buses: map.queryRenderedFeatures({layers: ['transport-buses']})
          .map(({properties}) => properties.line)
          .sort(),
        directions: map.queryRenderedFeatures({layers: ['transport-bus-directions']})
          .map(({properties}) => properties.line)
          .sort()
      };
    });
  const readRenderedRouteLines = () =>
    page.evaluate(() => window.kompasDebug.map.queryRenderedFeatures({layers: ['transport-routes']})
      .map(({properties}) => properties.line)
      .sort());
  const readVisibleTransportLayers = () =>
    page.evaluate(() => window.kompasDebug.map.getStyle().layers
      .filter(({id}) => id.startsWith('transport-'))
      .filter(({id}) => window.kompasDebug.map.getLayoutProperty(id, 'visibility') === 'visible')
      .map(({id}) => id)
      .sort());
  const selectedStopPreviewLayerIds = [
    'transport-bus-directions',
    'transport-buses',
    'transport-routes',
    'transport-selected-bus',
    'transport-selected-line',
    'transport-selected-line-casing',
    'transport-selected-line-numbers',
    'transport-selected-stop'
  ];

  await expect.poll(readVehicleLines).toEqual(['1B', '6']);
  await expect.poll(readSelectedLineNumbers).toEqual(stopLineNumbers);
  await expect.poll(readRenderedBusAndDirectionLines).toEqual({
    buses: ['1B', '6'],
    directions: ['1B', '6']
  });
  await expect.poll(readRenderedRouteLines).toEqual(['1B', '6']);
  await expect.poll(readVisibleTransportLayers).toEqual(selectedStopPreviewLayerIds);

  const lineChip = page.locator('.line-chip').filter({hasText: '1B'});
  await lineChip.click();
  await expect(lineChip).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(readVehicleLines).toEqual(['1B']);
  await expect.poll(readSelectedLineNumbers).toEqual(['1B']);
  await expect.poll(readRenderedBusAndDirectionLines).toEqual({buses: ['1B'], directions: ['1B']});
  await expect.poll(readRenderedRouteLines).toEqual(['1B']);
  await settled(page);
  expect(await readCameraState()).toEqual(cameraAfterSelection);

  await openMenu(page);
  await settled(page);
  const cameraBeforeTransportToggle = await readCameraState();
  const transportToggle = page.locator('#transport-toggle');
  await transportToggle.click();
  await expect(transportToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#place-category')).toHaveText('Bus stop');
  await expect.poll(readVehicleLines).toEqual(['1B', '6', '99']);
  await expect.poll(() => page.evaluate(() =>
    window.kompasDebug.map.getLayoutProperty('transport-stops', 'visibility')
  )).toBe('visible');
  await settled(page);
  expect(await readCameraState()).toEqual(cameraBeforeTransportToggle);

  await transportToggle.click();
  await expect(transportToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#place-category')).toHaveText('Bus stop');
  await expect.poll(readVehicleLines).toEqual(['1B']);
  await expect.poll(readVisibleTransportLayers).toEqual(selectedStopPreviewLayerIds);
  await settled(page);
  expect(await readCameraState()).toEqual(cameraBeforeTransportToggle);
  await closeMenu(page);

  await settled(page);
  const cameraBeforeClose = await readCameraState();
  await closeCard(page);
  await expect.poll(readVehicleLines).toEqual([]);
  await expect.poll(readSelectedLineNumbers).toEqual([]);
  await settled(page);
  expect(await readCameraState()).toEqual(cameraBeforeClose);

  await openMenu(page);
  await transportToggle.click();
  await expect(transportToggle).toHaveAttribute('aria-pressed', 'true');
  await transportToggle.click();
  await expect(transportToggle).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(readVisibleTransportLayers).toEqual([]);
  await closeMenu(page);

  await search.fill('');
  await search.fill(stop.properties.name);
  await page.locator(`.result[data-id="${stop.properties.entityId}"]`).click();
  await expect.poll(readVehicleLines).toEqual(['1B', '6']);
  await expect.poll(readSelectedLineNumbers).toEqual(stopLineNumbers);
  await expect.poll(readVisibleTransportLayers).toEqual(selectedStopPreviewLayerIds);
  const busPoint = await page.evaluate(vehicleId => {
    const map = window.kompasDebug.map;
    const sourceData = map.getSource('transport').serialize().data;
    const vehicleFeature = sourceData.features.find(({properties}) => properties.id === vehicleId);
    const screenPoint = map.project(vehicleFeature.geometry.coordinates);
    const canvasBounds = map.getCanvas().getBoundingClientRect();
    return {x: canvasBounds.left + screenPoint.x, y: canvasBounds.top + screenPoint.y};
  }, 'bus-1b');
  await page.mouse.click(busPoint.x, busPoint.y);
  await expect(page.locator('#place-category')).toHaveText('Bus · line 1B');
  await expect(page.locator('#place-card')).toContainText('1B');
  await expect.poll(readSelectedLineNumbers).toEqual(['1B']);
  await expect.poll(readVehicleLines).toEqual(['1B']);
  await expect.poll(readRenderedBusAndDirectionLines).toEqual({buses: ['1B'], directions: ['1B']});
});

test('a pinned building number opens its address details and route actions', async ({page}) => {
  const building = pinnedEntityById().get('way/154644839');
  const buildings = JSON.parse(readPinnedSource('buildings.geojson'));
  const buildingFeature = buildings.features.find(feature => feature.properties.entityId === building.entityId);
  const labelPoint = buildingFeature.properties.labelPoint;
  const street = pinnedEntityById().get(building.links['addr:streetEntityId']);
  const addressName = `${street.facts.name} ${building.facts['addr:housenumber']}`;
  const buildingType = building.facts.building.replaceAll('_', ' ');
  const buildingCategory = buildingType[0].toUpperCase() + buildingType.slice(1);
  await ready(page);
  await page.evaluate(coordinates => {
    window.kompasDebug.map.jumpTo({center: coordinates, zoom: 18});
  }, labelPoint);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.map.areTilesLoaded())).toBe(true);
  await mapIdle(page);
  const renderedLayers = await page.evaluate(coordinates => {
    const map = window.kompasDebug.map;
    const {x, y} = map.project(coordinates);
    const point = [x, y];
    return {
      building: map.queryRenderedFeatures(point, {layers: ['buildings']}),
      number: map.queryRenderedFeatures(point, {layers: ['building-numbers']})
    };
  }, labelPoint);
  expect(renderedLayers.building.some(feature => feature.properties.entityId === building.entityId)).toBe(true);
  expect(renderedLayers.number.some(feature => feature.properties.entityId === building.entityId)).toBe(true);

  const point = await page.evaluate(coordinates => {
    const map = window.kompasDebug.map;
    const screenPoint = map.project(coordinates);
    const canvasBounds = map.getCanvas().getBoundingClientRect();
    return {x: canvasBounds.left + screenPoint.x, y: canvasBounds.top + screenPoint.y};
  }, labelPoint);
  await page.mouse.click(point.x, point.y);

  await expect(page.locator('#place-category')).toHaveText(buildingCategory);
  await expect(page.locator('#place-name')).toHaveText(addressName);
  await expect(page.locator('#place-details')).toContainText(building.entityId);
  await expect(page.locator('#point-from')).toBeVisible();
  await expect(page.locator('#point-to')).toBeVisible();
  await page.locator('#point-from').click();
  await expect(page.locator('#route-from')).toContainText(addressName);
});

test('a pinned place card resolves its linked street address', async ({page}) => {
  const place = pinnedEntityById().get('node/10007380492');
  const street = pinnedEntityById().get(place.links['addr:streetEntityId']);
  const address = `${street.facts.name} ${place.facts['addr:housenumber']}`;
  await ready(page);
  await tapRenderedPlace(page, place.iconPoint, place.entityId);
  await expect(page.locator('#place-name')).toHaveText(place.facts.name);
  const sourceUrl = `https://www.openstreetmap.org/${place.entityId}`;
  const sourceLink = page.locator('#place-details').getByRole('link', {name: 'View source ↗'});
  await expect(sourceLink).toHaveAttribute('href', sourceUrl);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.selected)).toBe(place.entityId);
  await expect(page.locator('#place-details')).toContainText(address);
  await expect(page.locator('#point-from')).toBeVisible();
});

test('Plan routes between two searched places through the full app @desktop', async ({page}) => {
  const providerRequests = await stubRoadProvider(page);
  await routeTestPlaces(page, nearbyPlaces);
  await ready(page);

  const search = page.locator('#search');
  await search.fill('Nearby place 0');
  const result = page.locator('.result');
  await expect(result).toContainText(['Nearby place 0']);
  await expect(result).toHaveCount(1);
  await result.click();
  await expect(page.locator('#place-name')).toHaveText('Nearby place 0');
  await page.locator('#point-from').click();
  await expect(page.locator('#route-from')).toContainText('Nearby place 0');

  // The previous list also has one row, so its name shows that the new list has arrived.
  await search.fill('Nearby place 1');
  await expect(result).toContainText(['Nearby place 1']);
  await expect(result).toHaveCount(1);
  await result.click();
  await expect(page.locator('#place-name')).toHaveText('Nearby place 1');
  await page.locator('#point-to').click();

  await expect(page.locator('#route-status')).toHaveText('3 min · 1.2 km');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const routeSource = window.kompasDebug.map.getSource('planned-route');
        return routeSource.serialize().data.features.length;
      })
    )
    .toBe(1);
  expect(providerRequests).toHaveLength(1);
  expect(providerRequests[0].mode).toBe('car');
  const providerURL = new URL(providerRequests[0].url);
  expect(providerURL.pathname).toContain('/routed-car/route/v1/driving/');
  const coordinatePair = providerURL.pathname.split('/').at(-1);
  const coordinateTexts = coordinatePair.split(';');
  const routeCoordinates = coordinateTexts.map(coordinateText => {
    const [longitudeText, latitudeText] = coordinateText.split(',');
    return [Number(longitudeText), Number(latitudeText)];
  });
  expect(routeCoordinates[0][0]).toBeCloseTo(19.26, 6);
  expect(routeCoordinates[0][1]).toBeCloseTo(42.44, 6);
  expect(routeCoordinates[1][0]).toBeCloseTo(19.264, 6);
  expect(routeCoordinates[1][1]).toBeCloseTo(42.44, 6);
  const endpoints = await page.evaluate(() => window.kompasDebug.endpoints);
  expect(endpoints.from.name).toBe('Nearby place 0');
  expect(endpoints.from.coordinates[0]).toBeCloseTo(19.26, 6);
  expect(endpoints.from.coordinates[1]).toBeCloseTo(42.44, 6);
  expect(endpoints.to.name).toBe('Nearby place 1');
  expect(endpoints.to.coordinates[0]).toBeCloseTo(19.264, 6);
  expect(endpoints.to.coordinates[1]).toBeCloseTo(42.44, 6);

  await page.getByRole('button', {name: 'Close route', exact: true}).click();

  await expect(page.locator('#route-card')).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const routeSource = window.kompasDebug.map.getSource('planned-route');
        return routeSource.serialize().data.features.length;
      })
    )
    .toBe(0);
  const clearedEndpoints = await page.evaluate(() => window.kompasDebug.endpoints);
  expect(clearedEndpoints).toEqual({from: null, to: null});
});

test.describe('navigation', {tag: ['@phone', '@phone-only']}, () => {
  const start = {longitude: 19.26, latitude: 42.44, accuracy: 5};
  test.use({permissions: ['geolocation'], geolocation: start});

  const mapOrientation = page =>
    page.evaluate(() => {
      const {map} = window.kompasDebug;
      return {isTilted: map.getPitch() > 30, bearing: Math.round(map.getBearing())};
    });

  // Every fix gets its own accuracy, so the status line proves that this one arrived.
  async function moveTo(page, longitude, latitude, accuracy) {
    await page.context().setGeolocation({longitude, latitude, accuracy});
    await expect(page.locator('#position-status')).toContainText(`±${accuracy} m`);
  }

  // MapLibre flings the map on when the hand was still moving in the last 160 ms before the release.
  const stillHandMilliseconds = 200;
  async function dragMap(page, {down}) {
    await page.mouse.move(200, 300);
    await page.mouse.down();
    await page.mouse.move(200, 300 + down, {steps: 5});
    await page.waitForTimeout(stillHandMilliseconds);
    await page.mouse.up();
  }

  const positionOnScreen = page =>
    page.evaluate(() => {
      const {map} = window.kompasDebug;
      const {features} = map.getSource('position').serialize().data;
      const {coordinates} = features.find(feature => feature.properties.part === 'position').geometry;
      const {x, y} = map.project(coordinates);
      return {x: Math.round(x), y: Math.round(y)};
    });

  test('follow a planned route with GPS, look around, leave it, and finish', async ({page}) => {
    const providerRequests = await stubRoadProvider(page);
    await routeTestPlaces(page, nearbyPlaces);
    await ready(page);
    const badge = page.locator('#position-badge');
    await expect(badge).toHaveAttribute('data-state', 'live');

    // A destination alone is enough: the route starts where the person is.
    await page.locator('#search').fill('Nearby place 1');
    await page.locator('.result', {hasText: 'Nearby place 1'}).click();
    await page.locator('#card-handle').click();
    await page.locator('#point-to').click();
    await expect(page.locator('#route-from')).toHaveText('Your location');
    await expect(page.locator('#route-status')).toHaveText('3 min · 1.2 km');

    // The route runs east, so the map tilts and turns until east is up, and the arrow points along the street.
    await page.getByRole('button', {name: 'Start', exact: true}).click();
    await expect(page.locator('#route-card')).toHaveAttribute('data-state', 'peek');
    await moveTo(page, 19.261, 42.44, 6);
    await expect.poll(() => mapOrientation(page)).toEqual({isTilted: true, bearing: 90});
    await expect(page.locator('#navigation-instruction')).toHaveText('Arrive at Nearby place 1');
    const arrowHeading = () =>
      page.evaluate(() => {
        const {features} = window.kompasDebug.map.getSource('position').serialize().data;
        return Math.round(features.find(feature => feature.properties.part === 'position').properties.heading);
      });
    await expect.poll(arrowHeading).toBe(90);

    // A short drag moves the arrow, and the map goes on with the person from there.
    const standardPlace = await positionOnScreen(page);
    await dragMap(page, {down: -120});
    await expect(badge).toHaveAttribute('data-following', 'third-person');
    const draggedPlace = await positionOnScreen(page);
    expect(standardPlace.y - draggedPlace.y).toBeGreaterThan(80);
    await moveTo(page, 19.2615, 42.44, 7);
    const distanceFrom = async place => {
      const {x, y} = await positionOnScreen(page);
      return Math.hypot(x - place.x, y - place.y);
    };
    await expect.poll(() => distanceFrom(draggedPlace)).toBeLessThan(3);
    await expect.poll(() => mapOrientation(page)).toEqual({isTilted: true, bearing: 90});

    // Further away the map stays where it was put. A press on the location button only brings it back.
    await dragMap(page, {down: 500});
    const locate = page.locator('#position-action');
    await expect(locate).toHaveAttribute('aria-label', /^Back to your location\./);
    const lookedAt = await camera(page);
    await moveTo(page, 19.262, 42.44, 8);
    expect((await camera(page)).center).toEqual(lookedAt.center);
    await locate.click();
    await expect(badge).toHaveAttribute('data-following', 'third-person');
    await expect(locate).toHaveAttribute('aria-label', /^Stop following\./);
    await expect.poll(() => distanceFrom(standardPlace)).toBeLessThan(3);
    await expect.poll(() => mapOrientation(page)).toEqual({isTilted: true, bearing: 90});

    // The orientation button switches to a flat map with north up, and back.
    const orientation = page.locator('#orientation-action');
    await orientation.click();
    await expect.poll(() => mapOrientation(page)).toEqual({isTilted: false, bearing: 0});
    await orientation.click();
    await expect.poll(() => mapOrientation(page)).toEqual({isTilted: true, bearing: 90});

    // Back leaves navigation and keeps the plan.
    await page.goBack();
    await expect(page.locator('#route-status')).toBeVisible();
    await expect(page.locator('#route-status')).toHaveText('3 min · 1.2 km');
    await expect.poll(() => mapOrientation(page)).toEqual({isTilted: false, bearing: 0});
    expect(providerRequests).toHaveLength(1);

    // About 330 m north of the route: only the person's own request asks for another one.
    await page.getByRole('button', {name: 'Start', exact: true}).click();
    await moveTo(page, 19.2612, 42.443, 9);
    await moveTo(page, 19.2613, 42.443, 10);
    await moveTo(page, 19.2614, 42.443, 11);
    await expect(page.locator('#navigation-instruction')).toHaveText('You are off the route');
    expect(providerRequests).toHaveLength(1);
    // The card is at its tallest here, and a cover screen still has to fit both map buttons above it.
    const phoneViewport = page.viewportSize();
    await page.setViewportSize({width: 340, height: 250});
    for (const id of ['orientation-action', 'position-action'])
      await expect(page.locator(`#${id}`)).toBeInViewport({ratio: 1});
    await page.setViewportSize(phoneViewport);
    await page.getByRole('button', {name: 'New route from here', exact: true}).click();
    await expect.poll(() => providerRequests.length).toBe(2);
    expect(new URL(providerRequests[1].url).pathname).toContain('/19.2614,42.443;');

    await moveTo(page, 19.2639, 42.44, 10);
    await moveTo(page, 19.264, 42.44, 11);
    await page.getByRole('button', {name: 'Finish', exact: true}).click();
    await expect(page.locator('#route-card')).toBeHidden();
    await expect(page.locator('#menu-toggle')).toBeFocused();
    await expect.poll(() => mapOrientation(page)).toEqual({isTilted: false, bearing: 0});
    expect(await page.evaluate(() => window.kompasDebug.endpoints)).toEqual({from: null, to: null});
  });
});

test.describe('map view buttons', {tag: ['@phone', '@phone-only']}, () => {
  const start = {longitude: 19.26, latitude: 42.44, accuracy: 5};
  test.use({permissions: ['geolocation'], geolocation: start});

  const mapDirection = page =>
    page.evaluate(() => {
      const {map} = window.kompasDebug;
      return {isTilted: map.getPitch() > 30, bearing: Math.round(map.getBearing())};
    });

  test('the location button goes through its three states and gives the map its own direction back', async ({page}) => {
    await ready(page);
    const badge = page.locator('#position-badge');
    const locate = page.locator('#position-action');
    await expect(badge).toHaveAttribute('data-state', 'live');

    await locate.click();
    await expect(badge).toHaveAttribute('data-following', 'centred');
    await expect.poll(() => mapDirection(page)).toEqual({isTilted: false, bearing: 0});

    // Walking south turns the map only in the third-person view.
    await page.context().setGeolocation({longitude: 19.26, latitude: 42.4395, accuracy: 6});
    await expect(page.locator('#position-status')).toContainText('±6 m');
    await expect.poll(() => mapDirection(page)).toEqual({isTilted: false, bearing: 0});
    await locate.click();
    await expect(badge).toHaveAttribute('data-following', 'third-person');
    await expect.poll(() => mapDirection(page).then(({bearing}) => Math.abs(bearing))).toBe(180);
    expect((await mapDirection(page)).isTilted).toBe(true);

    await locate.click();
    await expect(badge).toHaveAttribute('data-following', 'none');
    await expect.poll(() => mapDirection(page)).toEqual({isTilted: false, bearing: 0});
  });

  test('away from the position the location button brings the map back before it changes its state', async ({page}) => {
    await ready(page);
    const badge = page.locator('#position-badge');
    const locate = page.locator('#position-action');
    await expect(badge).toHaveAttribute('data-state', 'live');
    await page.evaluate(() => window.kompasDebug.map.jumpTo({center: [19.3, 42.4], zoom: 16}));
    await expect(locate).toHaveAttribute('aria-label', /^Back to your location\./);

    await locate.click();
    await expect(badge).toHaveAttribute('data-following', 'none');
    await expect.poll(async () => (await camera(page)).center[0]).toBeCloseTo(start.longitude, 3);
    await expect(locate).toHaveAttribute('aria-label', /^Follow your location\./);
    await locate.click();
    await expect(badge).toHaveAttribute('data-following', 'centred');
  });

  test('the orientation button turns north up and back, until a hand turns the map', async ({page}) => {
    await ready(page);
    const orientation = page.locator('#orientation-action');
    await expect(page.locator('#position-badge')).toHaveAttribute('data-state', 'live');
    // Nothing is followed, so the map turns where the person looks and does not travel to the position.
    const lookedAt = [19.25, 42.43];
    await page.evaluate(center => window.kompasDebug.map.jumpTo({center, bearing: 120, pitch: 40}), lookedAt);
    const expectStillLookingThere = async () => {
      const [longitude, latitude] = (await camera(page)).center;
      expect(longitude).toBeCloseTo(lookedAt[0], 5);
      expect(latitude).toBeCloseTo(lookedAt[1], 5);
    };
    await orientation.click();
    await expect(orientation).toHaveAttribute('aria-label', /Turn the map back$/);
    await expect.poll(() => mapDirection(page)).toEqual({isTilted: false, bearing: 0});
    await expectStillLookingThere();
    await orientation.click();
    await expect.poll(() => mapDirection(page)).toEqual({isTilted: true, bearing: 120});
    await expectStillLookingThere();

    await orientation.click();
    await expect.poll(() => mapDirection(page)).toEqual({isTilted: false, bearing: 0});
    await page.mouse.move(200, 400);
    await page.mouse.down({button: 'right'});
    await page.mouse.move(320, 400, {steps: 5});
    await page.mouse.up({button: 'right'});
    await expect(orientation).toHaveAttribute('aria-label', /Turn north up$/);

    // Let the right-button drag finish on the next frame so its end does not interrupt the flight.
    await settled(page);
    const flightCenter = [19.28, 42.45];
    const flightZoom = 17;
    await page.evaluate(
      ({center, zoom}) => {
        window.kompasDebug.map.jumpTo({bearing: 90});
        window.kompasDebug.map.flyTo({center, zoom, duration: 1000});
      },
      {center: flightCenter, zoom: flightZoom}
    );
    const isMovingToDestination = await page.evaluate(() => window.kompasDebug.map.isMoving());
    expect(isMovingToDestination).toBe(true);
    await orientation.click();
    await expect.poll(() => mapDirection(page)).toEqual({isTilted: false, bearing: 0});
    await settled(page);
    const arrivedDirection = await mapDirection(page);
    expect(arrivedDirection).toEqual({isTilted: false, bearing: 0});
    const arrivedCamera = await camera(page);
    expect(arrivedCamera.center[0]).toBeCloseTo(flightCenter[0], 5);
    expect(arrivedCamera.center[1]).toBeCloseTo(flightCenter[1], 5);
    expect(arrivedCamera.zoom).toBeCloseTo(flightZoom, 3);

    const interruptedCenter = [19.25, 42.43];
    await page.evaluate(center => {
      window.kompasDebug.map.jumpTo({bearing: 90});
      window.kompasDebug.map.flyTo({center, zoom: 15, duration: 3500});
    }, interruptedCenter);
    const isMovingBeforeDrag = await page.evaluate(() => window.kompasDebug.map.isMoving());
    expect(isMovingBeforeDrag).toBe(true);
    await orientation.click();
    await page.mouse.move(200, 400);
    await page.mouse.down();
    await page.mouse.move(320, 400, {steps: 5});
    await page.mouse.up();
    await settled(page);
    const directionAfterDrag = await mapDirection(page);
    expect(directionAfterDrag.bearing).toBe(90);
    await expect(orientation).toHaveAttribute('aria-label', /Turn north up$/);
  });
});

test('a selected canonical place keeps its identity across zoom and satellite changes', async ({page}) => {
  const placeId = 'node/selection-fixture';
  const coordinates = [19.26, 42.44];
  const placeCollection = {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      geometry: {type: 'Point', coordinates},
      properties: {entityId: placeId, name: 'Building cafe', category: 'food', kind: 'cafe'}
    }]
  };
  await routeTestPlaces(page, placeCollection);
  await ready(page);
  await openMenu(page);
  await page.getByRole('button', {name: 'Satellite', exact: true}).click();
  await page.evaluate(
    coordinates => window.kompasDebug.map.jumpTo({center: coordinates, zoom: 8}),
    coordinates
  );
  await openMenu(page);
  await page.locator('.result').first().click();
  await expect(page.locator('#place-name')).toHaveText('Building cafe');
  for (const zoom of [15, 17, 20]) {
    await page.evaluate(
      ({coordinates, zoom}) => window.kompasDebug.map.jumpTo({center: coordinates, zoom}),
      {coordinates, zoom}
    );
    // Satellite tiles need their own limit under software rendering; it does not shorten selection assertions.
    await expect
      .poll(() => page.evaluate(() => window.kompasDebug.map.areTilesLoaded()), {timeout: SLOW_TILES_MILLISECONDS})
      .toBe(true);
    await expect.poll(() => page.evaluate(() => window.kompasDebug.selected)).toBe(placeId);
  }
  await closeCard(page);
  await expect.poll(() => page.evaluate(() => window.kompasDebug.selected)).toBeNull();
});
