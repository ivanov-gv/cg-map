import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import path from 'node:path';
import {createCanonicalSelection, entryForListing, selectionDetails} from './selection.js';
import {createMapDataClient} from './map-data.js';

const artifactDirectory = fileURLToPath(new URL('../../../../dist/editor/', import.meta.url));
const artifactURL = pathToFileURL(`${artifactDirectory}${path.sep}`).href;

// Reads the artifact made from the exact pinned packages, without a browser or network server.
function artifactRequest(url) {
  const pathname = fileURLToPath(url);
  if (!fileSystem.existsSync(pathname)) return {ok: false, status: 404};
  return {
    ok: true,
    status: 200,
    json: async () => JSON.parse(fileSystem.readFileSync(pathname, 'utf8'))
  };
}

// Answers the point query with every rendered feature there, so the owner gate is what the tests isolate.
function fakeMap(hits, styleLayers) {
  const installedLayerIds = new Set(styleLayers.map(layer => layer.id));
  return {
    getStyle: () => ({layers: styleLayers}),
    getLayer: layerId => (installedLayerIds.has(layerId) ? {} : undefined),
    queryRenderedFeatures: () => hits
  };
}

function recordingHighlight() {
  const shownEntityIds = [];
  return {
    shownEntityIds,
    show: entityId => shownEntityIds.push(entityId),
    clear: () => shownEntityIds.push(null)
  };
}

async function selectionAt(hits, styleLayers) {
  const client = createMapDataClient({baseURL: artifactURL, request: artifactRequest});
  const resolver = await client.entityResolver();
  const highlight = recordingHighlight();
  const selection = createCanonicalSelection({map: fakeMap(hits, styleLayers), resolver, highlight});
  return {selection, highlight};
}

const buildingAndGreenStyle = [
  {id: 'buildings', 'source-layer': 'buildings'},
  {id: 'land', 'source-layer': 'green_areas'}
];

// Both real pinned features contain [19.318573, 42.376672]; a tap there is inside a building and a shaded green area.
test('a tap on two picked layers selects only the picked layer entity', async () => {
  const hits = [
    {layer: {id: 'buildings'}, properties: {entityId: 'way/1171581404', kind: 'building'}},
    {layer: {id: 'land'}, properties: {entityId: 'derived:shade-way-153927332', kind: 'shade'}}
  ];
  const {selection, highlight} = await selectionAt(hits, buildingAndGreenStyle);

  const listings = selection.selectAt('green', {x: 20, y: 30});

  assert.deepEqual(listings.map(listing => listing.entityId), ['derived:shade-way-153927332']);
  assert.deepEqual(highlight.shownEntityIds, ['derived:shade-way-153927332']);
});

// The pinned road way/1028505352 lies on the pinned bridge way/1414090937 and links to it, as core draws that deck.
test('a picked layer selects the entity core resolves through a link', async () => {
  const hits = [
    {
      layer: {id: 'road-casing'},
      properties: {entityId: 'way/1028505352', bridgeEntityId: 'way/1414090937'}
    }
  ];
  const {selection} = await selectionAt(hits, [{id: 'road-casing', 'source-layer': 'roads'}]);

  const listings = selection.listingsAtPoint('roads', {x: 20, y: 30});

  assert.deepEqual(listings.map(listing => listing.entityId), ['way/1414090937']);
  assert.equal(listings[0].owner, 'bridges.geojson');
});

test('an empty tap selects nothing and clears the highlight', async () => {
  const {selection, highlight} = await selectionAt([], buildingAndGreenStyle);
  highlight.show('way/1171581404');

  const listings = selection.selectAt('buildings', {x: 20, y: 30});

  assert.deepEqual(listings, []);
  assert.deepEqual(highlight.shownEntityIds, ['way/1171581404', null]);
});

// Core draws no stop layer, so the stops layer has no map layer ids and its objects come from its list.
test('a picked layer core does not draw has no selectable map layers', async () => {
  const {selection} = await selectionAt([], buildingAndGreenStyle);

  assert.deepEqual(selection.drawnLayerIds('stops'), []);
  assert.deepEqual(selection.listingsAtPoint('stops', {x: 20, y: 30}), []);
});

// The inspector reads the catalog's own identity, not a source feature index.
test('a listing shows the pinned entity id, kind, facts and links', async () => {
  const client = createMapDataClient({baseURL: artifactURL, request: artifactRequest});
  const catalog = await client.loadCatalog();
  const entity = catalog.entities.find(candidate =>
    candidate.facts?.name && Object.keys(candidate.links ?? {}).length > 0);
  assert.ok(entity, 'the pinned catalog must have a named entity with links');
  const resolver = await client.entityResolver();

  const details = selectionDetails(resolver.resolve(entity.entityId));

  assert.deepEqual(details, {
    entityId: entity.entityId,
    kind: entity.kind,
    title: entity.facts.name,
    facts: entity.facts,
    links: entity.links
  });
});

// A retained edit action gets the working entry by owner and stable id, wherever that entry now sits.
test('the editable adapter matches a real pinned entity by stable id, not by position', async () => {
  const client = createMapDataClient({baseURL: artifactURL, request: artifactRequest});
  const resolver = await client.entityResolver();
  const listing = resolver.resolve('way/1171581404');
  const movedEntry = {filename: 'buildings.geojson', key: '9', feature: {id: 'way/1171581404'}};
  const otherEntry = {filename: 'buildings.geojson', key: '3', feature: {id: 'way/999999'}};

  assert.equal(entryForListing(listing, [otherEntry, movedEntry]), movedEntry);
  assert.equal(entryForListing(listing, [otherEntry]), null);
});

// Picking another layer clears the highlight before the next layer selects anything.
test('a layer switch clears the highlight', async () => {
  const hits = [
    {layer: {id: 'buildings'}, properties: {entityId: 'way/1171581404', kind: 'building'}},
    {layer: {id: 'land'}, properties: {entityId: 'derived:shade-way-153927332', kind: 'shade'}}
  ];
  const {selection, highlight} = await selectionAt(hits, buildingAndGreenStyle);

  selection.selectAt('buildings', {x: 20, y: 30});
  selection.clear();
  selection.selectAt('green', {x: 20, y: 30});

  assert.deepEqual(highlight.shownEntityIds, [
    'way/1171581404',
    null,
    'derived:shade-way-153927332'
  ]);
});

// app.js used to turn overlay hits into entries by array index. The tap now goes through the canonical selection only.
test('the Editor app selects a map tap through the canonical selection', () => {
  const appSource = fileSystem.readFileSync(new URL('../app.js', import.meta.url), 'utf8');

  assert.match(appSource, /canonicalSelection\?\.selectAt\(activeLayer\.id, event\.point\)/);
  assert.doesNotMatch(appSource, /roadsClickTarget\(/);
});
