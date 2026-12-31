#!/usr/bin/env node
// Measures how the editor copes with source files larger than today's, using the built artifact in a real browser. Each
// larger file repeats its features at an offset, so nothing is written to data/sources and the map itself stays the same.
// Usage: make -C apps/editor measure-datasets [FACTORS="1 2 4 8"]. Results and their date live in README.md.
import {chromium} from '@playwright/test';
import {spawn} from 'node:child_process';
import crypto from 'node:crypto';
import fileSystem from 'node:fs';
import {fileURLToPath} from 'node:url';

const artifactSources = fileURLToPath(new URL('../../../dist/editor/data/editor-bundle/', import.meta.url));
const serverTool = fileURLToPath(new URL('../../../platform/tools/serve.py', import.meta.url));
const port = Number(process.env.MEASURE_PORT ?? 9899);
const pageURL = `http://127.0.0.1:${port}/`;
// The layers on the two largest files, which are the ones that grow.
const measuredLayers = [
  {id: 'buildings', name: 'Buildings', filename: 'buildings.geojson'},
  {id: 'roads', name: 'Roads & paths', filename: 'roads.geojson'}
];
const scaledFiles = measuredLayers.map(({filename}) => filename);
// Far enough that a repeat does not sit on the original, and small enough to stay valid coordinates.
const repeatOffsetDegrees = 0.01;
const serverStartMilliseconds = 15000;
const serverPollMilliseconds = 100;
const longOperationMilliseconds = 300000;
const browserArguments = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

const offsetCoordinates = (coordinates, offsetDegrees) =>
  typeof coordinates[0] === 'number'
    ? [coordinates[0] + offsetDegrees, coordinates[1]]
    : coordinates.map(part => offsetCoordinates(part, offsetDegrees));

const offsetGeometry = (geometry, offsetDegrees) =>
  geometry && {...geometry, coordinates: offsetCoordinates(geometry.coordinates, offsetDegrees)};

// A repeat is an object of its own, so it gets an ID of its own. Its links still lead to the originals.
function repeatedFeature(feature, repeat) {
  if (repeat === 0) return feature;
  const entityId = `${feature.properties.entityId}-repeat-${repeat}`;
  return {
    ...feature,
    properties: {...feature.properties, entityId},
    geometry: offsetGeometry(feature.geometry, repeat * repeatOffsetDegrees)
  };
}

function repeatedCollection(collection, factor) {
  const features = Array.from({length: factor}, (_unused, repeat) =>
    collection.features.map(feature => repeatedFeature(feature, repeat))
  ).flat();
  return {...collection, features};
}

// The source files of one size, and the manifest that makes the editor accept them.
function scaledBundle(factor) {
  const manifest = JSON.parse(fileSystem.readFileSync(`${artifactSources}manifest.json`));
  const filesByName = new Map();
  for (const layer of manifest.layers) {
    const original = fileSystem.readFileSync(artifactSources + layer.filename);
    const isScaled = scaledFiles.includes(layer.filename);
    const collection = isScaled ? repeatedCollection(JSON.parse(original), factor) : null;
    const bytes = isScaled ? Buffer.from(JSON.stringify(collection)) : original;
    filesByName.set(layer.filename, bytes);
    layer.bytes = bytes.byteLength;
    layer.sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    if (isScaled) layer.featureCount = collection.features.length;
  }
  filesByName.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
  return filesByName;
}

async function elapsedMilliseconds(operation) {
  const startedAt = performance.now();
  await operation();
  return Math.round(performance.now() - startedAt);
}

const usedHeapMegabytes = page =>
  page.evaluate(() => Math.round(performance.memory.usedJSHeapSize / 1024 / 1024));

// The editor shows this status only once the map reports that it has drawn the layer.
async function openLayer(page, {id, name}) {
  await page.getByRole('button', {name: 'Layers', exact: true}).click();
  await page.locator(`[data-layer="${id}"]`).click();
  await page.locator('#status').filter({hasText: `${name} ·`}).filter({hasText: 'objects'}).waitFor({
    timeout: longOperationMilliseconds
  });
}

// Returns the timings and heap of one size, from a fresh page. Workers are blocked, as in the browser tests, so the bundle
// comes from the route below.
async function measure(browser, factor) {
  const bundle = scaledBundle(factor);
  const context = await browser.newContext({serviceWorkers: 'block', viewport: {width: 1280, height: 800}});
  const page = await context.newPage();
  await page.route('**/data/editor-bundle/*', route => {
    const filename = new URL(route.request().url()).pathname.split('/').pop();
    return route.fulfill({body: bundle.get(filename), contentType: 'application/json'});
  });
  const result = {factor};
  result.startupMilliseconds = await elapsedMilliseconds(async () => {
    await page.goto(pageURL);
    await page.locator('#status').filter({hasText: 'Browse'}).waitFor({timeout: longOperationMilliseconds});
  });
  for (const layer of measuredLayers) {
    result[`${layer.name} milliseconds`] = await elapsedMilliseconds(() => openLayer(page, layer));
  }
  result.heapMegabytes = await usedHeapMegabytes(page);
  await context.close();
  return result;
}

function parseFactors(text) {
  const factors = text.trim().split(/\s+/).map(Number);
  const areValid = factors.every(factor => Number.isInteger(factor) && factor > 0);
  if (!areValid) throw new Error(`FACTORS must be positive whole numbers, not "${text}".`);
  return factors;
}

const isPageAnswering = () =>
  fetch(pageURL)
    .then(response => response.ok)
    .catch(() => false);

// Fails if the server exits first.
async function waitForServer(server) {
  let exitCode = null;
  server.once('exit', code => (exitCode = code ?? 1));
  const deadline = Date.now() + serverStartMilliseconds;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, serverPollMilliseconds));
    if (exitCode !== null) throw new Error(`The server on port ${port} exited with code ${exitCode}.`);
    if (await isPageAnswering()) return;
  }
  throw new Error(`The server on port ${port} did not answer.`);
}

async function main() {
  const factors = parseFactors(process.env.FACTORS ?? '1 2 4 8');
  // Whatever already listens there would answer in place of this server, and be measured instead.
  if (await isPageAnswering()) throw new Error(`Port ${port} is already in use. Set MEASURE_PORT.`);
  const server = spawn('python3', [serverTool, '--port', String(port), '--app', 'editor'], {
    stdio: ['ignore', 'ignore', 'inherit']
  });
  try {
    await waitForServer(server);
    const browser = await chromium.launch({args: browserArguments});
    const results = [];
    for (const factor of factors) results.push(await measure(browser, factor));
    await browser.close();
    console.table(results);
  } finally {
    server.kill();
  }
}

await main();
