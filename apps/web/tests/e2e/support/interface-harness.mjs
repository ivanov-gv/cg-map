// Serves the real interface DOM and CSS on Web's own origin, then mounts only MapInterface and its feature modules.
// The page never loads app.js, MapLibre or the archive: a small browser module supplies the app callbacks and a fake
// result list, so layout, dock, fold, gesture and keyboard cases run without starting the whole application.
import {readFile} from 'node:fs/promises';

const harnessPageName = 'interface-harness.html';
const harnessModuleName = 'interface-harness-browser.mjs';

function harnessDocument(moduleURL, appDocument, installerName) {
  const withoutAppScripts = appDocument.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
  const installer = `<script type="module">
    import {${installerName}} from '${moduleURL}';
    window.${installerName} = ${installerName};
  </script>`;
  return withoutAppScripts.replace('</head>', `${installer}</head>`);
}

function appBaseOf(appBase) {
  return appBase.endsWith('/') ? appBase : `${appBase}/`;
}

// Serves the committed markup and styles with one browser installer and no app.js, MapLibre or archive. Each component
// harness supplies its own installer name so one page cannot install two controllers at once.
export async function openComponentHarness(page, appBase, {moduleName, pageName, installerName, options = {}}) {
  const baseURL = appBaseOf(appBase);
  const moduleURL = new URL(moduleName, baseURL).href;
  const source = await readFile(new URL(`./${moduleName}`, import.meta.url), 'utf8');
  await page.route(moduleURL, route =>
    route.fulfill({contentType: 'text/javascript', body: source.replaceAll('__APP_BASE__', baseURL)})
  );
  const appDocument = await readFile(new URL('../../../../../dist/web/index.html', import.meta.url), 'utf8');
  const pageURL = new URL(pageName, baseURL).href;
  await page.route(pageURL, route =>
    route.fulfill({contentType: 'text/html', body: harnessDocument(moduleURL, appDocument, installerName)})
  );
  await page.goto(pageURL);
  await page.waitForFunction(name => typeof window[name] === 'function', installerName);
  await page.evaluate(({name, values}) => window[name](values), {name: installerName, values: options});
}

// One harness for every interface browser test: the committed markup and styles, real interface modules, no app.js.
export async function openInterfaceHarness(page, appBase, options = {}) {
  await openComponentHarness(page, appBase, {
    moduleName: harnessModuleName,
    pageName: harnessPageName,
    installerName: 'installInterfaceHarness',
    options
  });
}

export const interfaceSnapshot = page => page.evaluate(() => window.interfaceHarness.snapshot());

// The fold handler holds a device-change reason through the resize burst. Wait for that reason to clear so assertions
// read the settled layout rather than an intermediate media-query state.
export async function setInterfaceViewport(page, viewport, device) {
  await page.setViewportSize(viewport);
  await page.waitForFunction(
    expected => document.body.dataset.device === expected &&
      typeof window.interfaceHarness?.isApplyingDeviceClassChange === 'function' &&
      !window.interfaceHarness.isApplyingDeviceClassChange(),
    device
  );
}

export const openInterfaceCard = (page, options) =>
  page.evaluate(values => window.interfaceHarness.openCard(values), options);

export const closeInterfaceCard = page => page.evaluate(() => window.interfaceHarness.closeCard());

export const openInterfaceRouteCard = page => page.evaluate(() => window.interfaceHarness.openRouteCard());

export const setInterfaceCategory = (page, category) =>
  page.evaluate(value => window.interfaceHarness.setCategory(value), category);

export const tapInterfaceEmptyMap = page => page.evaluate(() => window.interfaceHarness.tapEmptyMap());

export const setInterfaceKeyboard = (page, height, offsetTop = 0) =>
  page.evaluate(
    values => window.interfaceHarness.setKeyboardHeight(values.height, values.offsetTop),
    {height, offsetTop}
  );

export const clearInterfaceKeyboard = page => page.evaluate(() => window.interfaceHarness.clearKeyboard());

const CARD_DRAG_STEPS = 5;
const CARD_DRAG_STEP_SECONDS = 0.012;

// CDP touches exercise the browser's real touch events. The end position is measured from the card and viewport so a
// step is sized by travel, not by a fixed pixel count that could become a flick on a different runner.
export async function swipeInterfaceCard(page, deltaY, {fromHeader = true} = {}) {
  const box = await page.locator('#place-card').boundingBox();
  const screenX = box.x + box.width / 2;
  const screenY = fromHeader ? box.y + 16 : box.y + box.height / 2;
  const edgeYPixels = deltaY < 0 ? 8 : page.viewportSize().height - 8;
  const distancePixels = edgeYPixels - screenY;
  const touch = await page.context().newCDPSession(page);
  const start = Date.now() / 1000;
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{x: screenX, y: screenY, id: 1}],
    timestamp: start
  });
  for (let step = 1; step <= CARD_DRAG_STEPS; step += 1)
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{x: screenX, y: screenY + (distancePixels * step) / CARD_DRAG_STEPS, id: 1}],
      timestamp: start + step * CARD_DRAG_STEP_SECONDS
    });
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
    timestamp: start + (CARD_DRAG_STEPS + 1) * CARD_DRAG_STEP_SECONDS
  });
  await touch.detach();
}

// Leaves the finger down so a test can inspect the card's mid-drag rectangle before releasing it.
export async function holdInterfaceCardDrag(page, deltaY, {steps = 6, stepMilliseconds = 12} = {}) {
  const box = await page.locator('#place-card').boundingBox();
  const screenX = box.x + box.width / 2;
  const screenY = box.y + 24;
  const touch = await page.context().newCDPSession(page);
  const start = Date.now() / 1000;
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{x: screenX, y: screenY, id: 1}],
    timestamp: start
  });
  for (let step = 1; step <= steps; step += 1)
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{x: screenX, y: screenY + (deltaY * step) / steps, id: 1}],
      timestamp: start + (step * stepMilliseconds) / 1000
    });
  return touch;
}

export const releaseInterfaceCardDrag = touch => touch.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});

// DOM touches carry explicit timestamps: a flick depends on velocity, which CDP timestamps cannot pin on a busy runner.
export function flickInterfaceCard(page, deltaY) {
  return page.evaluate(distancePixels => {
    const card = document.getElementById('place-card');
    const box = card.getBoundingClientRect();
    const clientX = box.left + box.width / 2;
    const startY = box.top + 24;
    const send = (type, yPixels, timeMilliseconds, isEnd = false) => {
      const touch = new Touch({identifier: 1, target: card, clientX, clientY: yPixels});
      const event = new TouchEvent(type, {
        bubbles: true,
        cancelable: true,
        touches: isEnd ? [] : [touch],
        changedTouches: [touch],
        targetTouches: isEnd ? [] : [touch]
      });
      Object.defineProperty(event, 'timeStamp', {value: timeMilliseconds});
      card.dispatchEvent(event);
    };
    const startMilliseconds = 1000;
    send('touchstart', startY, startMilliseconds);
    [0.25, 0.65, 1].forEach((fraction, index) =>
      send('touchmove', startY + distancePixels * fraction, startMilliseconds + (index + 1) * 12)
    );
    send('touchend', startY + distancePixels, startMilliseconds + 48, true);
  }, deltaY);
}

export const wheelOverInterfaceCard = (page, deltaY) =>
  page.locator('#place-card').evaluate((element, amount) => {
    element.dispatchEvent(new WheelEvent('wheel', {deltaY: amount, bubbles: true, cancelable: true}));
  }, deltaY);
