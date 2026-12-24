import test from 'node:test';
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import path from 'node:path';
import {createCanonicalSelection} from './selection.js';
import {createMapDataClient} from './map-data.js';

const artifactDirectory = fileURLToPath(new URL('../../../../dist/editor/', import.meta.url));
const artifactURL = pathToFileURL(`${artifactDirectory}${path.sep}`).href;
const point = {x: 20, y: 30};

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

const client = createMapDataClient({baseURL: artifactURL, request: artifactRequest});

// Answers a point query with what is drawn there on the asked layers, the topmost first, as MapLibre does.
function mapWith(styleLayers, hits) {
  const installedLayerIds = new Set(styleLayers.map(({id}) => id));
  return {
    getStyle: () => ({layers: styleLayers}),
    getLayer: layerId => (installedLayerIds.has(layerId) ? {} : undefined),
    // The box may be left out, which asks for the whole screen.
    queryRenderedFeatures: (...query) => hits.filter(({layer}) => query.at(-1).layers.includes(layer.id))
  };
}

const selectionWith = async (styleLayers, hits, placeLayerIds) =>
  createCanonicalSelection({map: mapWith(styleLayers, hits), resolver: await client.entityResolver(), placeLayerIds});

const entryOf = (filename, key, properties) => ({filename, key, feature: {type: 'Feature', properties, geometry: null}});
const buildingEntry = entryOf('buildings.geojson', '7', {entityId: 'way/1171581404', kind: 'building'});
const shadeEntry = entryOf('green-areas.geojson', '2', {entityId: 'derived:shade-way-153927332', kind: 'shade'});
const buildingAndGreenStyle = [
  {id: 'buildings', 'source-layer': 'buildings'},
  {id: 'land', 'source-layer': 'green_areas'}
];
// Both real pinned features contain [19.318573, 42.376672]; a tap there is inside a building and a shaded green area.
const buildingAndGreenHits = [
  {layer: {id: 'buildings'}, properties: {entityId: 'way/1171581404', kind: 'building'}},
  {layer: {id: 'land'}, properties: {entityId: 'derived:shade-way-153927332', kind: 'shade'}}
];

test('a tap on objects of two layers selects only that of the picked layer', async () => {
  const selection = await selectionWith(buildingAndGreenStyle, buildingAndGreenHits);
  assert.deepEqual(selection.entriesAt(['green-areas.geojson'], point, [shadeEntry]), [shadeEntry]);
  assert.deepEqual(selection.entriesAt(['buildings.geojson'], point, [buildingEntry]), [buildingEntry]);
});

test('an object that the picked layer does not offer cannot be selected, also where core draws it', async () => {
  const selection = await selectionWith(buildingAndGreenStyle, buildingAndGreenHits);
  assert.deepEqual(selection.entriesAt(['buildings.geojson'], point, []), []);
  assert.deepEqual(selection.entriesAt(['buildings.geojson'], point, [shadeEntry]), []);
});

test('an object is found by its stable identity, wherever it sits in its file', async () => {
  const selection = await selectionWith(buildingAndGreenStyle, buildingAndGreenHits);
  const other = {...buildingEntry, key: '3', feature: {...buildingEntry.feature, properties: {entityId: 'way/999999'}}};
  const moved = {...buildingEntry, key: '9'};
  assert.deepEqual(selection.entriesAt(['buildings.geojson'], point, [other, moved]), [moved]);
});

// The pinned road way/1028505352 lies on the pinned bridge way/1414090937 and links to it.
test('a tap on a road selects the piece of road, not the street or the bridge it belongs to', async () => {
  const properties = {entityId: 'way/1028505352', bridgeEntityId: 'way/1414090937', streetEntityId: 'local:street'};
  const selection = await selectionWith(
    [{id: 'road-casing', 'source-layer': 'roads'}],
    [{layer: {id: 'road-casing'}, properties}]
  );
  const road = entryOf('roads.geojson', '4', {entityId: 'way/1028505352', kind: 'service'});
  const bridge = entryOf('bridges.geojson', '1', {entityId: 'way/1414090937', kind: 'bridge'});
  assert.deepEqual(selection.entriesAt(['roads.geojson', 'bridges.geojson'], point, [bridge, road]), [road]);
});

test('the parts of a split object are told apart', async () => {
  const part = entityPart => entryOf('surface.geojson', String(entityPart), {entityId: 'way/5', entityPart, kind: 'river'});
  const selection = await selectionWith(
    [{id: 'waterways', 'source-layer': 'surface'}],
    [{layer: {id: 'waterways'}, properties: {entityId: 'way/5', entityPart: 1}}]
  );
  const [first, second] = [part(0), part(1)];
  assert.deepEqual(selection.entriesAt(['surface.geojson'], point, [first, second]), [second]);
});

test('a place marker selects every place that core drew it for, once', async () => {
  const catalog = await client.loadCatalog();
  const [cafe, shop] = catalog.entities.filter(({owner, parts}) => owner === 'places.geojson' && !parts);
  const marker = {
    layer: {id: 'place-icons-1'},
    properties: {activeIds: JSON.stringify([cafe.entityId, shop.entityId])}
  };
  const entries = [cafe, shop].map(({entityId}, index) => entryOf('places.geojson', String(index), {entityId}));
  const styleLayers = [{id: 'place-icons-1'}, {id: 'place-names-1'}];
  const selection = await selectionWith(
    styleLayers,
    [marker, {...marker, layer: {id: 'place-names-1'}}],
    styleLayers.map(({id}) => id)
  );
  assert.deepEqual(selection.entriesAt(['places.geojson'], point, entries), entries);
});

test('everything that core draws of the picked files on the screen is found, each object once', async () => {
  const hits = [...buildingAndGreenHits, buildingAndGreenHits[0]];
  const selection = await selectionWith(buildingAndGreenStyle, hits);
  const hiddenEntry = entryOf('buildings.geojson', '8', {entityId: 'way/8', kind: 'building'});

  assert.deepEqual(selection.entriesInView(['buildings.geojson'], [hiddenEntry, buildingEntry]), [buildingEntry]);
  assert.deepEqual(selection.entriesInView(['green-areas.geojson'], [shadeEntry]), [shadeEntry]);
  // Asking the map with no layer at all would answer with every layer.
  assert.deepEqual(selection.entriesInView(['transit-routes.json'], [buildingEntry]), []);
});

test('an empty tap selects nothing, and so does a layer that core does not draw', async () => {
  const selection = await selectionWith(buildingAndGreenStyle, []);
  assert.deepEqual(selection.entriesAt(['buildings.geojson'], point, [buildingEntry]), []);
  assert.deepEqual(selection.drawnLayerIds(['transit-routes.json']), []);
  assert.deepEqual(selection.entriesAt(['transit-routes.json'], point, [buildingEntry]), []);
});
