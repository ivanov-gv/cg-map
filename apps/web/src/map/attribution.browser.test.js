// Attribution browser tests mount the real map and footer without starting the full app.
import {test, expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {openMapHarness} from '../../tests/e2e/support/map-harness.mjs';

const webPackage = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const appName = 'Kompas';
const compactFooterPrefix = `${appName} ${webPackage.version} · `;
const licenceText = '© OpenStreetMap contributors · ODbL · Natural Earth';
const shortCommit = 'a';
const longCommit = 'a'.repeat(200);

test.beforeEach(async ({page}, testInfo) => {
  const build = {name: appName, version: webPackage.version, commit: shortCommit};
  await openMapHarness(page, testInfo.project.use.baseURL, {build});
});

async function renderFooterForBuild(page, build) {
  await page.evaluate(async footerBuild => {
    const {renderMapAttribution} = await import('/map/attribution.js');
    renderMapAttribution(window.mapHarness.getMap(), footerBuild);
  }, build);
}

async function expectFooterVersion(page, expectedText, fullText, keepsCommit) {
  const attribution = page.locator('#map-attribution');
  await expect(attribution).toHaveText(expectedText);

  const fullLineOverflows = await attribution.evaluate((element, text) => {
    const originalNodes = [...element.childNodes];
    element.textContent = text;
    const overflows = element.scrollWidth > element.clientWidth + 1;
    element.replaceChildren(...originalNodes);
    return overflows;
  }, fullText);
  expect(fullLineOverflows).toBe(!keepsCommit);

  const metrics = await attribution.evaluate(element => {
    const style = getComputedStyle(element);
    return {
      whiteSpace: style.whiteSpace,
      height: element.getBoundingClientRect().height,
      lineHeight: parseFloat(style.lineHeight),
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth
    };
  });
  expect(metrics.whiteSpace).toBe('nowrap');
  expect(metrics.height).toBeLessThanOrEqual(metrics.lineHeight + 1);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  await expect(attribution.locator('a[href="https://www.openstreetmap.org/copyright"]')).toHaveCount(1);
}

test('attribution appears in dock footer and updates with satellite toggle', async ({page}) => {
  await page.evaluate(() => window.mapHarness.waitForMapLoad());
  await page.locator('#menu-toggle').click();
  await expect(page.locator('.maplibregl-ctrl-attrib')).toHaveCount(0);

  const attribution = page.locator('#map-attribution');
  await expect(attribution).toBeVisible();

  const fullFooterPrefix = `${compactFooterPrefix}${shortCommit} · `;
  await expect(attribution).toHaveText(fullFooterPrefix + licenceText);
  const osmLink = attribution.locator('a[href="https://www.openstreetmap.org/copyright"]');
  await expect(osmLink).toHaveCount(1);

  await page.getByRole('button', {name: 'Satellite', exact: true}).click();
  await expect.poll(() => page.evaluate(() => window.mapHarness.snapshot().satellite)).toBe(true);
  const emapaLink = attribution.locator('a[href="https://emapa.me/"]');
  await expect(emapaLink).toHaveCount(1);
  await expect(attribution).toHaveText(compactFooterPrefix + licenceText + ' · Imagery: eMapa · Ortofoto 2025');

  await page.getByRole('button', {name: 'Satellite', exact: true}).click();
  await expect.poll(() => page.evaluate(() => window.mapHarness.snapshot().satellite)).toBe(false);
  await expect(emapaLink).toHaveCount(0);
  await expect(attribution).toHaveText(fullFooterPrefix + licenceText);

  const attributionBeforeTransport = await attribution.textContent();
  await page.getByRole('button', {name: 'Transport', exact: true}).click();
  await expect.poll(() => page.evaluate(() => window.mapHarness.snapshot().transport)).toBe(true);
  await expect(attribution).toHaveText(attributionBeforeTransport);
});

test('dock footer shows the build version on one line at Flip, Mobile and desktop', async ({page}) => {
  const viewports = [
    {width: 1280, height: 800, device: 'desktop', commit: shortCommit, keepsCommit: true},
    {width: 412, height: 840, device: 'mobile', commit: shortCommit, keepsCommit: true},
    {width: 374, height: 241, device: 'flip', commit: longCommit, keepsCommit: false}
  ];

  for (const viewport of viewports) {
    await page.setViewportSize({width: viewport.width, height: viewport.height});
    await expect.poll(() => page.locator('body').getAttribute('data-device')).toBe(viewport.device);
    await page.locator('#menu-toggle').click();

    const build = {name: appName, version: webPackage.version, commit: viewport.commit};
    await renderFooterForBuild(page, build);

    const fullText = `${compactFooterPrefix}${viewport.commit} · ${licenceText}`;
    const compactText = `${compactFooterPrefix}${licenceText}`;
    const expectedText = viewport.keepsCommit ? fullText : compactText;
    await expectFooterVersion(page, expectedText, fullText, viewport.keepsCommit);
    await page.locator('#menu-toggle').click();
  }
});

test('attribution refreshes when a source is added after load', async ({page}) => {
  await page.evaluate(() => window.mapHarness.waitForMapLoad());
  await page.locator('#menu-toggle').click();

  const attribution = page.locator('#map-attribution');
  const addedCredit = attribution.locator('a[href="https://example.org/"]');
  await expect(addedCredit).toHaveCount(0);

  await page.evaluate(() => {
    const map = window.mapHarness.getMap();
    map.addSource('test-credit', {
      type: 'geojson',
      data: {type: 'FeatureCollection', features: []},
      attribution: '<a href="https://example.org/">Test credit</a>'
    });
    map.addLayer({
      id: 'test-credit-layer',
      type: 'symbol',
      source: 'test-credit',
      layout: {'text-field': 'test'}
    });
  });

  await expect(addedCredit).toHaveCount(1);
  await expect(addedCredit).toHaveText('Test credit');
  await expect(attribution.locator('a[href="https://www.openstreetmap.org/copyright"]')).toHaveCount(1);
});