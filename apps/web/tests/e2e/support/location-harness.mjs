// Mounts the location component on Web's own origin using the shared real-DOM component harness.
import {openComponentHarness} from './interface-harness.mjs';

const harnessPageName = 'location-harness.html';
const harnessModuleName = 'location-harness-browser.mjs';

export async function openLocationHarness(page, appBase, options = {}) {
  await openComponentHarness(page, appBase, {
    moduleName: harnessModuleName,
    pageName: harnessPageName,
    installerName: 'installLocationHarness',
    options
  });
  await page.waitForFunction(() => window.locationHarness?.isReady());
}

export const locationSnapshot = page => page.evaluate(() => window.locationHarness.snapshot());

export const setLocationFix = (page, fix) => page.evaluate(value => window.locationHarness.setFix(value), fix);

export const failLocationFix = (page, error) => page.evaluate(value => window.locationHarness.fail(value), error);