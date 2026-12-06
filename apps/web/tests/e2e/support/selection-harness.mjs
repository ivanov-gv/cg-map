// Opens the selection component harness on Web's own origin. The page mounts the real card, interface and selection
// modules with a fake map; app.js, MapLibre and the archive are never loaded.
import {openComponentHarness} from './interface-harness.mjs';

const harnessPageName = 'selection-harness.html';
const harnessModuleName = 'interface-harness-browser.mjs';

export function openSelectionHarness(page, appBase, options = {}) {
  return openComponentHarness(page, appBase, {
    moduleName: harnessModuleName,
    pageName: harnessPageName,
    installerName: 'installSelectionHarness',
    options
  });
}

export const selectionSnapshot = page => page.evaluate(() => window.selectionHarness.snapshot());
export const selectionMapState = page => page.evaluate(() => window.selectionHarness.mapState());
export const tapSelectionMap = page => page.evaluate(() => window.selectionHarness.tap());
export const setSelectionHits = (page, hits) => page.evaluate(values => window.selectionHarness.setHits(values), hits);
export const setSelectionCamera = (page, camera) =>
  page.evaluate(values => window.selectionHarness.setCamera(values), camera);
export const setSelectionMoving = (page, value) =>
  page.evaluate(moving => window.selectionHarness.setMoving(moving), value);
export const emitSelectionIdle = page => page.evaluate(() => window.selectionHarness.emitIdle());
export const chooseSelectionResult = (page, id) =>
  page.evaluate(value => window.selectionHarness.choose(value), id);
export const setSelectionFilter = (page, filter) =>
  page.evaluate(values => window.selectionHarness.setFilter(values), filter);
export const setSelectionResults = (page, results) =>
  page.evaluate(values => window.selectionHarness.setResults(values), results);
export const showSelectionPoint = (page, point, feature, settings = {}) =>
  page.evaluate(
    values => window.selectionHarness.showPoint(values.point, values.feature, values.settings),
    {point, feature, settings}
  );
export const showSelectionPlace = (page, placeId) =>
  page.evaluate(value => window.selectionHarness.showPlace(value), placeId);
export const closeSelectionCard = (page, shouldRestoreFocus = true, settings = {}) =>
  page.evaluate(
    values => window.selectionHarness.closeCard(values.shouldRestoreFocus, values.settings),
    {shouldRestoreFocus, settings}
  );
export const setSelectionRouteEndpoint = (page, role) =>
  page.evaluate(value => window.selectionHarness.setRouteEndpoint(value), role);
export const clearSelectionEndpoints = page =>
  page.evaluate(() => window.selectionHarness.clearRouteEndpoints());
export const setSelectionKeyboard = (page, height, offsetTop = 0) =>
  page.evaluate(
    values => window.selectionHarness.setKeyboardHeight(values.height, values.offsetTop),
    {height, offsetTop}
  );
export const clearSelectionKeyboard = page => page.evaluate(() => window.selectionHarness.clearKeyboard());
