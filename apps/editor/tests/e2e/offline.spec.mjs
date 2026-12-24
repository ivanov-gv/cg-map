import {test, expect} from '@playwright/test';
import {createHash} from 'node:crypto';
import fileSystem from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {browseStatus, drawChoice, layerButton} from './workspace.mjs';

// Each test runs against its own server, so that it can publish a new release or disappear altogether.
const artifactDirectory = fileURLToPath(new URL('../../../../dist/editor/', import.meta.url));
const contentTypes = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.geojson': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp'
};
const readyMessage = 'Saved on this device. Works offline.';

// Opens the requested workspace panel without closing it if it is already open.
async function openPanel(page, name) {
  const button = page.getByRole('button', {name, exact: true});
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
}


// overrides maps a path to the bytes a release serves there instead of the built file. requests records every read.
// outsideFiles maps a whole pathname to {type, text} of another app beside this one. A given port brings back the same
// origin, whose service-worker caches must survive the restart.
function startReleaseServer(pathPrefix = '/', port = 0) {
  const state = {overrides: new Map(), requests: [], heldPaths: new Map(), outsideFiles: new Map()};
  const server = http.createServer(async (request, response) => {
    const requestPathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const outsideFile = state.outsideFiles.get(requestPathname);
    if (outsideFile) {
      response.writeHead(200, {'Content-Type': outsideFile.type}).end(outsideFile.text);
      return;
    }
    const requestPath = requestPathname.slice(pathPrefix.length) || 'index.html';
    state.requests.push({path: requestPath, range: request.headers.range});
    if (state.heldPaths.has(requestPath)) await state.heldPaths.get(requestPath);
    const filePath = path.join(artifactDirectory, requestPath);
    const isServable = state.overrides.has(requestPath) || (fileSystem.existsSync(filePath) && fileSystem.statSync(filePath).isFile());
    if (!isServable) {
      response.writeHead(404).end();
      return;
    }
    const bytes = state.overrides.get(requestPath) ?? fileSystem.readFileSync(filePath);
    const headers = {'Content-Type': contentTypes[path.extname(requestPath)] ?? 'application/octet-stream'};
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '');
    if (range) {
      const [first, last] = [Number(range[1]), Math.min(Number(range[2]), bytes.length - 1)];
      headers['Content-Range'] = `bytes ${first}-${last}/${bytes.length}`;
      response.writeHead(206, headers).end(bytes.subarray(first, last + 1));
      return;
    }
    response.writeHead(200, headers).end(bytes);
  });
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  return new Promise(resolve => {
    server.listen(port, '127.0.0.1', () => {
      resolve({
        ...state,
        url: `http://127.0.0.1:${server.address().port}${pathPrefix}`,
        stop: () =>
          new Promise(closed => {
            for (const socket of sockets) socket.destroy();
            server.close(closed);
          })
      });
    });
  });
}

const readArtifact = file => fileSystem.readFileSync(path.join(artifactDirectory, file));

const sha256Of = bytes => createHash('sha256').update(bytes).digest('hex');

// What a real build changes for a new release: the worker's bytes, the manifest and at least one page file.
function publishNewRelease(server, marker) {
  const previousPage = readArtifact('index.html');
  const page = Buffer.from(previousPage.toString().replace('Kompas · layer editor', `Kompas · layer editor ${marker}`));
  const manifest = readArtifact('offline-manifest.js')
    .toString()
    .replace(sha256Of(previousPage), sha256Of(page))
    .replace(/release = "[a-f0-9]+"/, `release = "${marker}"`);
  server.overrides.set('offline-manifest.js', Buffer.from(manifest));
  server.overrides.set('sw.js', Buffer.concat([Buffer.from(`// ${marker}\n`), readArtifact('sw.js')]));
  server.overrides.set('index.html', page);
}

// A map release has a new content-named file. Trailing bytes leave a PMTiles archive readable while changing its hash.
function publishNewMap(server, servedArchiveBytes = null) {
  const mapMetadata = readArtifact('data/map.json');
  const previousName = JSON.parse(mapMetadata).archive;
  const archive = Buffer.concat([readArtifact(`data/${previousName}`), Buffer.from('new map release')]);
  const nextName = `montenegro-${sha256Of(archive).slice(0, 16)}.pmtiles`;
  const nextMetadata = Buffer.from(JSON.stringify({archive: nextName}));
  const manifest = server.overrides
    .get('offline-manifest.js')
    .toString()
    .replaceAll(previousName, nextName)
    .replace(sha256Of(readArtifact(`data/${previousName}`)), sha256Of(archive))
    .replace(sha256Of(mapMetadata), sha256Of(nextMetadata));
  server.overrides.set('offline-manifest.js', Buffer.from(manifest));
  server.overrides.set('data/map.json', nextMetadata);
  server.overrides.set(`data/${nextName}`, servedArchiveBytes ?? archive);
}

const editorCaches = page => page.evaluate(() => caches.keys());
// Opening a cache recreates a deleted one, so an entry count tells us the archive is still stored, not just named.
const storedEntryCount = (page, cacheName) =>
  page.evaluate(async name => (await caches.open(name)).keys().then(keys => keys.length), cacheName);
const isShellCacheOf = (name, release) => name === `editor-shell-${release}`;

const expectBrowse = page => expect(page.locator('#status')).toHaveText(browseStatus);

const openUntilOffline = async (page, server) => {
  await page.goto(server.url);
  await expectBrowse(page);
  await expect(page.locator('#offline-status')).toContainText(readyMessage, {timeout: 60000});
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
};

const renderedBasemapFeatures = page => page.evaluate(() => window.editorDebug.map.queryRenderedFeatures().length);

test.describe('offline-first install under a URL prefix', () => {
  test.use({serviceWorkers: 'allow'});

  test('installs and opens offline under a project prefix', {tag: '@phone'}, async ({page}) => {
    const server = await startReleaseServer('/cg-map/');
    try {
      await openUntilOffline(page, server);
      await server.stop();
      await page.reload();
      await expectBrowse(page);
      await expect.poll(() => renderedBasemapFeatures(page)).toBeGreaterThan(0);
    } finally {
      await server.stop();
    }
  });

  // Bug: the worker that a browser keeps from the web app's old place one folder up was taken for the Editor's own, and the
  // Editor said that it works offline before anything was stored.
  test('a worker left by the web app one folder up is not taken for its own', async ({page}) => {
    const server = await startReleaseServer('/cg-map/editor/');
    try {
      const webAppWorker = `
        self.addEventListener('install', () => self.skipWaiting());
        self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));`;
      server.outsideFiles.set('/cg-map/', {type: 'text/html', text: '<!DOCTYPE html><title>Web app</title>'});
      server.outsideFiles.set('/cg-map/sw.js', {type: 'text/javascript', text: webAppWorker});
      await page.goto(new URL('/cg-map/', server.url).href);
      await page.evaluate(async () => {
        await navigator.serviceWorker.register('sw.js', {scope: './'});
        await navigator.serviceWorker.ready;
      });

      // Only the Editor's worker reads this file, so holding it keeps the install going while the page opens.
      let releaseFile;
      server.heldPaths.set('icon-512.png', new Promise(resolve => (releaseFile = resolve)));
      await page.goto(server.url);
      await expectBrowse(page);
      await expect(page.locator('#offline-status')).toHaveText('Saving the editor on this device…');
      expect(await page.evaluate(() => navigator.serviceWorker.controller.scriptURL)).toMatch(/\/cg-map\/sw\.js$/);
      await page.evaluate(() => (window.isSamePage = true));

      releaseFile();
      await expect(page.locator('#offline-status')).toContainText(readyMessage, {timeout: 60000});
      await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller.scriptURL)).toMatch(/\/editor\/sw\.js$/);
      expect(await page.evaluate(() => window.isSamePage), 'a first install needs no reload').toBe(true);
    } finally {
      await server.stop();
    }
  });
});

test.describe('offline-first install', () => {
  test.use({serviceWorkers: 'allow'});

  let server;
  test.beforeEach(async () => {
    server = await startReleaseServer();
  });
  test.afterEach(async () => {
    await server.stop();
  });

  test('warns when the browser may clear offline storage', async ({page}) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator.storage, 'persist', {value: async () => false});
    });
    await openUntilOffline(page, server);
    await expect(page.locator('#offline-notice')).toBeVisible();
    await page.locator('#offline-notice').click();
    await expect(page.locator('#offline-status')).toContainText('may clear it if storage runs low');
  });

  test('the editor is installable', {tag: '@phone'}, async ({page, browserName}) => {
    test.skip(browserName !== 'chromium', 'The installability report is a Chromium protocol.');
    await openUntilOffline(page, server);
    const browser = await page.context().newCDPSession(page);
    const {installabilityErrors} = await browser.send('Page.getInstallabilityErrors');
    // Playwright's isolated contexts always report this one. It is about the test browser, not the app.
    const errors = installabilityErrors.map(({errorId}) => errorId).filter(id => id !== 'in-incognito');
    expect(errors).toEqual([]);
    const {url} = await browser.send('Page.getAppManifest');
    expect(url).toBe(`${server.url}manifest.webmanifest`);
  });

  test('with the server gone it still opens, shows the map, edits, saves and exports', async ({page}, testInfo) => {
    await openUntilOffline(page, server);
    await server.stop();
    await page.reload();
    await expectBrowse(page);
    await expect(page.locator('#error')).toBeHidden();
    await expect.poll(() => renderedBasemapFeatures(page)).toBeGreaterThan(0);

    await openPanel(page, 'Layers');
    await layerButton(page, 'places').click();
    await expect(page.locator('#status')).toContainText('editable');
    await openPanel(page, 'Tools');
    await drawChoice(page).click();
    const center = await page.evaluate(() => {
      const bounds = window.editorDebug.map.getCanvas().getBoundingClientRect();
      return {x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2};
    });
    await page.mouse.click(center.x, center.y);
    await page.locator('[name="name"]').fill('Added offline');
    await page.getByLabel('What it is', {exact: true}).selectOption('amenity=cafe');
    await page.locator('[name="phone"]').fill('+382 20 123 456');
    await page.locator('#apply-edit').click();
    await expect(page.locator('#editor')).toHaveAttribute('hidden', '');

    await page.reload();
    await expect(page.locator('#review-message')).toHaveText('Restored your saved draft.');
    await openPanel(page, 'Changes');
    await page.locator('#export-changeset').click();
    await page.locator('#changeset-author').fill('Offline Test');
    await page.locator('#changeset-reason').fill('Works without a server');
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#confirm-export').click();
    const download = await downloadPromise;
    const savedPath = testInfo.outputPath(download.suggestedFilename());
    await download.saveAs(savedPath);
    const {operations} = JSON.parse(fileSystem.readFileSync(savedPath));
    expect(operations[0].after.properties.name).toBe('Added offline');
    expect(operations[0].after.properties.phone).toBe('+382 20 123 456');
  });

  test('a new release waits for a click, then replaces the map and its caches', async ({page}) => {
    await openUntilOffline(page, server);
    const previousArchiveCache = (await editorCaches(page)).find(name => name.startsWith('editor-archive-'));
    publishNewRelease(server, 'second-release');
    server.requests.length = 0;
    await page.reload();
    await openPanel(page, 'Layers');
    await expect(page.locator('#update-app')).toBeVisible({timeout: 60000});
    await expect(page).toHaveTitle('Kompas · layer editor');
    const archiveDownloads = server.requests.filter(
      ({path: filePath, range}) => filePath.endsWith('.pmtiles') && !range
    );
    expect(archiveDownloads).toEqual([]);

    await openPanel(page, 'Layers');
    await page.locator('#update-app').click();
    await expect(page).toHaveTitle('Kompas · layer editor second-release');
    await expect(page.locator('#update-app')).toHaveAttribute('hidden', '');
    await expectBrowse(page);
    await expect(page.locator('#offline-status')).toContainText(readyMessage);
    await expect.poll(() => renderedBasemapFeatures(page)).toBeGreaterThan(0);

    // The shell-only update must still have the map that the first install saved.
    const releasePort = Number(new URL(server.url).port);
    await server.stop();
    await page.reload();
    await expect(page).toHaveTitle('Kompas · layer editor second-release');
    await expectBrowse(page);
    await expect.poll(() => renderedBasemapFeatures(page)).toBeGreaterThan(0);
    expect(await editorCaches(page)).toContain(previousArchiveCache);
    expect(await storedEntryCount(page, previousArchiveCache)).toBeGreaterThan(0);
    server = await startReleaseServer('/', releasePort);

    publishNewRelease(server, 'third-release');
    publishNewMap(server);
    await page.reload();
    await openPanel(page, 'Layers');
    await expect(page.locator('#update-app')).toBeVisible({timeout: 60000});
    await openPanel(page, 'Layers');
    await page.locator('#update-app').click();
    await expect(page).toHaveTitle('Kompas · layer editor third-release');
    await expect(page.locator('#offline-status')).toContainText(readyMessage);
    await expect.poll(() => editorCaches(page).then(names => names.length)).toBe(2);
    const cacheNames = await editorCaches(page);
    expect(cacheNames.some(name => isShellCacheOf(name, 'third-release'))).toBe(true);
    expect(cacheNames).not.toContain(previousArchiveCache);

    await server.stop();
    await page.reload();
    await expect(page).toHaveTitle('Kompas · layer editor third-release');
    await expectBrowse(page);
    await expect.poll(() => renderedBasemapFeatures(page)).toBeGreaterThan(0);
    await expect(page.locator('#error')).toBeHidden();
  });

  test('unfinished work blocks the update until it is saved or undone', async ({page}) => {
    await page.addInitScript(() => {
      const realSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (window.isStorageFull) throw new Error('quota exceeded');
        return realSetItem.call(this, key, value);
      };
    });
    await openUntilOffline(page, server);
    publishNewRelease(server, 'second-release');
    await page.reload();
    await openPanel(page, 'Layers');
    await expect(page.locator('#update-app')).toBeVisible({timeout: 60000});

    await openPanel(page, 'Layers');
    await layerButton(page, 'places').click();
    await expect(page.locator('#status')).toContainText('editable');
    await openPanel(page, 'Tools');
    await drawChoice(page).click();
    await expect(page.locator('#update-app')).toBeDisabled();
    await page.locator('#mode-cancel').click();
    await expect(page.locator('#update-app')).toBeEnabled();

    await page.evaluate(() => {
      window.isStorageFull = true;
    });
    await openPanel(page, 'Tools');
    await drawChoice(page).click();
    const center = await page.evaluate(() => {
      const bounds = window.editorDebug.map.getCanvas().getBoundingClientRect();
      return {x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2};
    });
    await page.mouse.click(center.x, center.y);
    await page.locator('[name="name"]').fill('Only in memory');
    await page.getByLabel('What it is', {exact: true}).selectOption('amenity=cafe');
    await page.locator('[name="phone"]').fill('+382 20 123 456');
    await page.locator('#apply-edit').click();
    await expect(page.locator('#error')).toContainText('Draft not saved');
    await expect(page.locator('#update-app')).toBeDisabled();
    await openPanel(page, 'Layers');
    await expect(page.locator('#update-hint')).toBeVisible();
    await page.evaluate(() => {
      window.isStorageFull = false;
    });
    await openPanel(page, 'Tools');
    await page.locator('#undo').click();
    await expect(page.locator('#update-app')).toBeEnabled();
  });

  test('a tampered or corrupt update is refused, and the working copy keeps working', async ({page}) => {
    await openUntilOffline(page, server);
    const cachesBefore = await editorCaches(page);
    publishNewRelease(server, 'second-release');
    server.overrides.set('app.js', Buffer.from('// tampered'));
    await page.reload();
    await expect(page.locator('#offline-status')).toHaveText('The update failed. This version keeps working.', {
      timeout: 60000
    });
    await expect(page.locator('#update-app')).toHaveAttribute('hidden', '');
    await expect(page).toHaveTitle('Kompas · layer editor');

    // A different broken release must not replace the working copy either.
    server.overrides.clear();
    publishNewRelease(server, 'third-release');
    publishNewMap(server, Buffer.from('corrupt archive'));
    await page.reload();
    await expect(page.locator('#offline-status')).toHaveText('The update failed. This version keeps working.', {
      timeout: 60000
    });
    await expect.poll(() => editorCaches(page).then(names => names.includes(cachesBefore[0]))).toBe(true);
    const cachesAfter = await editorCaches(page);
    for (const name of cachesBefore) expect(cachesAfter).toContain(name);
    expect(cachesAfter.some(name => isShellCacheOf(name, 'third-release'))).toBe(false);

    await server.stop();
    await page.reload();
    await expectBrowse(page);
    await expect(page).toHaveTitle('Kompas · layer editor');
    await expect.poll(() => renderedBasemapFeatures(page)).toBeGreaterThan(0);
  });

  test('a version activating while a newer one downloads cannot leave a broken offline copy', async ({page}) => {
    await openUntilOffline(page, server);
    publishNewRelease(server, 'second-release');
    await page.reload();
    await openPanel(page, 'Layers');
    await expect(page.locator('#update-app')).toBeVisible({timeout: 60000});

    publishNewRelease(server, 'third-release');
    let releaseStyle;
    server.heldPaths.set('style.css', new Promise(resolve => (releaseStyle = resolve)));
    server.requests.length = 0;
    await page.reload();
    await expect(page.locator('#offline-status')).toHaveText('Downloading a new version…', {timeout: 60000});
    await expect(page.locator('#update-app')).toHaveAttribute('hidden', '');
    await expect.poll(() => server.requests.some(({path: filePath}) => filePath === 'style.css')).toBe(true);

    // Closing every window would do the same as this message: the older waiting version takes over.
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      registration.waiting.postMessage({type: 'activate-update'});
    });
    await expect(page).toHaveTitle('Kompas · layer editor second-release');
    releaseStyle();
    server.heldPaths.clear();
    await openPanel(page, 'Layers');
    await expect(page.locator('#update-app')).toBeVisible({timeout: 60000});
    await openPanel(page, 'Layers');
    await page.locator('#update-app').click();
    await expect(page).toHaveTitle('Kompas · layer editor third-release', {timeout: 30000});
    await expect(page.locator('#offline-status')).toContainText(readyMessage);
    await expect.poll(() => editorCaches(page).then(names => names.length)).toBe(2);

    await server.stop();
    await page.reload();
    await expect(page).toHaveTitle('Kompas · layer editor third-release');
    await expectBrowse(page);
  });

  test('an update that the browser found before the editor asked is shown while it downloads', async ({page}) => {
    await openUntilOffline(page, server);
    publishNewRelease(server, 'second-release');
    let releaseStyle;
    server.heldPaths.set('style.css', new Promise(resolve => (releaseStyle = resolve)));
    // What the browser does by itself a moment after a page opens, and sooner than a slow start of the editor.
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await new Promise(resolve => {
        registration.addEventListener('updatefound', resolve, {once: true});
        registration.update();
      });
    });
    await page.reload();
    await expect(page.locator('#offline-status')).toHaveText('Downloading a new version…');
    await expect(page.locator('#update-app')).toHaveAttribute('hidden', '');

    releaseStyle();
    server.heldPaths.clear();
    await openPanel(page, 'Layers');
    await expect(page.locator('#update-app')).toBeVisible({timeout: 60000});
  });

  test('a failed reinstall of the build in use keeps that build', async ({page}) => {
    await openUntilOffline(page, server);
    publishNewRelease(server, 'second-release');
    await page.reload();
    await openPanel(page, 'Layers');
    await expect(page.locator('#update-app')).toBeVisible({timeout: 60000});
    // Going back to the first build gives it the same cache name as the one in use, and this copy of it is bad.
    server.overrides.clear();
    server.overrides.set('style.css', Buffer.from('/* interrupted */'));
    await page.reload();
    await expect(page.locator('#offline-status')).toHaveText(
      'A new version is ready. A newer one failed to download.',
      {
        timeout: 60000
      }
    );
    await openPanel(page, 'Layers');
    await expect(page.locator('#update-app')).toBeVisible();
    await server.stop();
    await page.reload();
    await expect(page).toHaveTitle('Kompas · layer editor');
    await expectBrowse(page);
  });

  test('every window reloads on an update, except one holding an open edit', async ({page, context}) => {
    await openUntilOffline(page, server);
    const quietWindow = await context.newPage();
    const busyWindow = await context.newPage();
    for (const editorWindow of [quietWindow, busyWindow]) {
      await editorWindow.goto(server.url);
      await expectBrowse(editorWindow);
    }
    await openPanel(busyWindow, 'Layers');
    await layerButton(busyWindow, 'places').click();
    await expect(busyWindow.locator('#status')).toContainText('editable');
    await openPanel(busyWindow, 'Tools');
    await drawChoice(busyWindow).click();
    await busyWindow.locator('.maplibregl-canvas').click();
    await busyWindow.locator('[name="name"]').fill('Still typing');

    publishNewRelease(server, 'second-release');
    await page.reload();
    await openPanel(page, 'Layers');
    await expect(page.locator('#update-app')).toBeVisible({timeout: 60000});
    await openPanel(page, 'Layers');
    await page.locator('#update-app').click();
    await expect(page).toHaveTitle('Kompas · layer editor second-release', {timeout: 30000});
    await expect(quietWindow).toHaveTitle('Kompas · layer editor second-release');
    await expect(busyWindow.locator('#offline-status')).toContainText('Finish and save your work, then reload.');
    await expect(busyWindow.locator('[name="name"]')).toHaveValue('Still typing');
  });

  test('an update the browser holds says how to finish, and reopening finishes it', async ({page, context}) => {
    await openUntilOffline(page, server);
    publishNewRelease(server, 'second-release');
    await page.reload();
    await openPanel(page, 'Layers');
    await expect(page.locator('#update-app')).toBeVisible({timeout: 60000});
    // Stands in for the race in update-quiet.js, which cannot be caused on demand: the new version never hears the request.
    await page.evaluate(() => {
      ServiceWorker.prototype.postMessage = () => {};
    });
    await openPanel(page, 'Layers');
    await page.locator('#update-app').click();
    await page.getByRole('button', {name: 'Layers', exact: true}).click();
    await expect(page.locator('#offline-notice')).toBeVisible({timeout: 30000});
    await page.locator('#offline-notice').click();
    await expect(page.getByText('Close every editor window')).toBeVisible();
    await expect(page).toHaveTitle('Kompas · layer editor');
    await page.close();
    const reopenedWindow = await context.newPage();
    await expect
      .poll(
        async () => {
          await reopenedWindow.goto(server.url);
          return reopenedWindow.locator('title').textContent();
        },
        {timeout: 30000}
      )
      .toBe('Kompas · layer editor second-release');
  });

  test('a failed first save says so, and the editor still opens', async ({page}) => {
    server.overrides.set('style.css', Buffer.from('/* tampered */'));
    await page.goto(server.url);
    await expectBrowse(page);
    await expect(page.locator('#offline-status')).toHaveText(
      'Could not save the editor for offline use. Reload to try again.',
      {timeout: 60000}
    );
    await expect(page.locator('#offline-status')).toHaveAttribute('role', 'alert');
  });
});
