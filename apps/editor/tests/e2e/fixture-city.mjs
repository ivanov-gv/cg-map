// A small test city as a source bundle. It holds one or a few objects of every type that the Editor knows, with outlines
// that share points as the real data does: the coast is one line of the sea, the land, the municipality and the country.
import {createHash} from 'node:crypto';
import {bundleVersion, sourceFiles} from '../../src/source-data/source-bundle.js';

export const cityCentre = [19.26, 42.44];
// About 11 m north and 8 m east: close enough that a whole block fits the smallest test window at zoom 18.
const step = 0.0001;
const roundedDegrees = value => Math.round(value * 1e7) / 1e7;

// A coordinate this many steps east and north of the centre.
export const at = (east, north) => [roundedDegrees(cityCentre[0] + east * step), roundedDegrees(cityCentre[1] + north * step)];

// The steps that a coordinate lies east and north of the centre, rounded for comparing.
export const stepsOf = ([longitude, latitude]) =>
  [(longitude - cityCentre[0]) / step, (latitude - cityCentre[1]) / step].map(value => Math.round(value * 10) / 10);

const points = corners => corners.map(([east, north]) => at(east, north));
const line = (...corners) => ({type: 'LineString', coordinates: points(corners)});
const ring = corners => [...points(corners), at(...corners[0])];
const polygon = (...rings) => ({type: 'Polygon', coordinates: rings.map(ring)});
const point = (east, north) => ({type: 'Point', coordinates: at(east, north)});
const square = (west, south, size) => [
  [west, south],
  [west + size, south],
  [west + size, south + size],
  [west, south + size]
];

const hash = `sha256:${'a'.repeat(64)}`;
const isFromOpenStreetMap = entityId => /^(node|way|relation)\//.test(entityId);
const identityOf = entityId => ({
  entityId,
  entityVersion: isFromOpenStreetMap(entityId) ? 1 : hash,
  sourceMemberships: isFromOpenStreetMap(entityId) ? [{sourceEntityId: entityId, sourceEntityVersion: 1}] : []
});
const feature = (entityId, properties, geometry) => ({
  type: 'Feature',
  properties: {...identityOf(entityId), ...properties},
  geometry
});

const mainStreet = 'local:00000000-0000-4000-8000-000000000001';
const sideStreet = 'local:00000000-0000-4000-8000-000000000002';
const farStreet = 'local:00000000-0000-4000-8000-000000000003';
const town = 'node/80';

const building = (number, corners, properties = {}) =>
  feature(`way/${number}`, {kind: 'building', building: 'yes', ...properties}, polygon(corners));
const street = (entityId, name) => feature(entityId, {kind: 'street', name, settlementEntityId: town}, null);
const road = (number, streetEntityId, [startNode, endNode], geometry) =>
  feature(
    `way/${number}`,
    {kind: 'residential', streetEntityId, startNode: `node/${startNode}`, endNode: `node/${endNode}`},
    geometry
  );
const contour = (elevation, corners) =>
  feature(`derived:contour-${elevation}`, {kind: 'contour', elevation}, {type: 'LineString', coordinates: ring(corners)});
const busStop = (number, name, geometry) =>
  feature(`epodgorica:${number}`, {kind: 'place', highway: 'bus_stop', name}, geometry);

const west = -600;
const east = 600;
const south = -600;
const north = 600;
const seaEdge = -900;
// The coast has a point in the middle, near the town, so that a test can move it.
const coast = [[west, south], [west, 0], [west, north]];
const border = [[0, north], [0, 0], [0, south]];
const lakeCorners = square(-9, 2, 3);

const surface = [
  feature('derived:ocean', {kind: 'sea'}, polygon([[seaEdge, south], ...coast, [seaEdge, north]])),
  feature('derived:land', {kind: 'land'}, polygon([...coast, [east, north], [east, south]], lakeCorners)),
  feature('way/60', {kind: 'lake', name: 'Town lake'}, polygon(lakeCorners)),
  feature('way/61', {kind: 'stream', name: 'Creek'}, line([-9, 8], [-7.5, 5]))
];

const administrative = [
  feature('relation/1', {kind: 'country', name: 'Country'}, polygon([...coast, [0, north], [east, north], [east, south], [0, south]])),
  feature(
    'relation/90',
    {kind: 'municipality', 'ISO3166-2': 'ME-01', name: 'West', labelPoint: at(-300, 0)},
    polygon([...coast, ...border])
  ),
  feature(
    'relation/91',
    {kind: 'municipality', 'ISO3166-2': 'ME-02', name: 'East', labelPoint: at(300, 0)},
    polygon([...border, [east, south], [east, north]])
  )
];

const buildings = [
  building(1, square(-3, 1, 2), {
    'addr:streetEntityId': mainStreet,
    'addr:housenumber': '14',
    'building:levels': '5',
    labelPoint: at(-2, 2)
  }),
  building(2, square(1, 1, 2)),
  // The whole building is a hotel, so it is a place itself.
  building(3, square(-3, -3, 2), {tourism: 'hotel', name: 'Town hotel', iconPoint: at(-2, -2)}),
  feature('node/10', {kind: 'entrance', entrance: 'main', ref: '1', buildingEntityId: 'way/1'}, point(-2, 1)),
  feature(
    'node/11',
    {kind: 'address', buildingEntityId: 'way/1', 'addr:streetEntityId': mainStreet, 'addr:housenumber': '14b'},
    point(-1.4, 2.6)
  )
];

const places = [
  feature('node/20', {kind: 'place', amenity: 'cafe', name: 'Corner cafe', buildingEntityId: 'way/1'}, point(-2.5, 2.5)),
  busStop(1, 'West stop', point(-5, 0.2)),
  busStop(2, 'Middle stop', point(0, 0.2)),
  busStop(3, 'East stop', point(5, 0.2))
];

const roads = [
  street(mainStreet, 'Main street'),
  street(sideStreet, 'Side street'),
  street(farStreet, 'Far street'),
  road(30, mainStreet, [300, 301], line([-6, 0], [0, 0], [6, 0])),
  road(31, sideStreet, [301, 302], line([6, 0], [6, 5])),
  road(32, farStreet, [303, 304], line([-6, -6], [6, -6])),
  feature('node/40', {kind: 'junction', junctionKind: 'crossing'}, point(0, 0))
];

const bridges = [
  feature(
    'way/33',
    {kind: 'bridge', name: 'Main street bridge', method: 'osm', osmTag: 'man_made=bridge', sourceRoadIds: ['way/30']},
    polygon(square(-1, -0.6, 2))
  )
];

const railways = [
  feature('way/34', {kind: 'rail', name: 'Rail to station', gauge: '1435'}, line([-8, 3], [8, 3])),
  feature('way/35', {kind: 'disused_rail'}, line([-8, 4], [-2, 4])),
  feature('way/36', {kind: 'platform', name: 'Platform 1'}, polygon(square(2, 3.2, 3))),
  feature('node/37', {kind: 'halt', name: 'Town halt'}, point(-4, 3)),
  feature('node/38', {kind: 'station', name: 'Town station'}, point(4, 3))
];

const greenAreas = [
  feature('way/50', {kind: 'park', name: 'Town park'}, polygon(square(2, -5, 4))),
  feature(
    'way/51',
    {kind: 'protected-area', name: 'Old forest', osmTag: 'leisure=nature_reserve'},
    polygon(square(8, -5, 2))
  )
];

const relief = [
  contour(40, square(10, 0, 10)),
  contour(60, square(12, 2, 6)),
  contour(80, square(14, 4, 2)),
  feature('node/70', {kind: 'summit', name: 'Town hill', ele: 92}, point(15, 5))
];

const canyonRims = [
  feature(
    'derived:rim-1',
    {kind: 'canyon-rim', bank: 'left', height: 10, method: 'dem-canyon-bank'},
    line([-9, 9], [-7, 9])
  )
];

const settlements = [
  feature(town, {kind: 'settlement', name: 'Town', place: 'town', source: 'OpenStreetMap'}, point(-3, 8)),
  feature('way/81', {kind: 'settlement-area', settlementEntityId: town}, polygon(square(-5, 6, 4)))
];

// Line 6 stops at the first two stops, there and back. No line stops at the third one.
const lineEntityId = 'relation/600';
const eastbound = 'relation/601';
const westbound = 'relation/602';
const transitRoutes = {
  version: 2,
  retrievedAt: '2026-10-18T19:54:19Z',
  source: 'https://example.org/fixture',
  lines: [{...identityOf(lineEntityId), number: '6', name: 'West - Middle', network: 'bus', colour: '#1b75bb'}],
  directions: [
    {...identityOf(eastbound), lineEntityId, headsign: 'Middle'},
    {...identityOf(westbound), lineEntityId, headsign: 'West'}
  ],
  variants: [
    {...identityOf('relation/603'), directionEntityId: eastbound, stops: ['epodgorica:1', 'epodgorica:2']},
    {...identityOf('relation/604'), directionEntityId: westbound, stops: ['epodgorica:2', 'epodgorica:1']}
  ],
  timingProfiles: []
};

const collectionWith = (features, fields = {}) => ({type: 'FeatureCollection', entitySchemaVersion: 2, ...fields, features});

const documents = {
  'administrative.geojson': collectionWith(administrative),
  'bridges.geojson': collectionWith(bridges),
  'buildings.geojson': collectionWith(buildings),
  'canyon-rims.geojson': collectionWith(canyonRims),
  'green-areas.geojson': collectionWith(greenAreas),
  'places.geojson': collectionWith(places),
  'railways.geojson': collectionWith(railways),
  'relief.geojson': collectionWith(relief),
  'roads.geojson': collectionWith(roads),
  'settlements.geojson': collectionWith(settlements),
  'surface.geojson': collectionWith(surface, {coverageExtent: [...at(seaEdge, south), ...at(east, north)]}),
  'transit-routes.json': transitRoutes
};

const featureCountOf = document =>
  document.features?.length ?? Object.values(document).filter(Array.isArray).flat().length;

function bundleOf(filenames) {
  const files = new Map(filenames.map(filename => [filename, JSON.stringify(documents[filename])]));
  const layers = filenames.map(filename => ({
    filename,
    sha256: createHash('sha256').update(files.get(filename)).digest('hex'),
    bytes: Buffer.byteLength(files.get(filename)),
    featureCount: featureCountOf(documents[filename])
  }));
  return {files, manifest: {version: bundleVersion, layers}};
}

const bundle = bundleOf(sourceFiles);

// Every source file of the city as text, with the manifest that the editor verifies it by.
export const fixtureBundle = () => bundle;

// Opens the Editor on the fixture city and waits for Browse.
export async function openFixtureCity(page) {
  const {files, manifest} = fixtureBundle();
  await page.route('**/data/editor-bundle/*', route => {
    const filename = new URL(route.request().url()).pathname.split('/').pop();
    if (filename === 'manifest.json') return route.fulfill({json: manifest});
    return route.fulfill({body: files.get(filename), contentType: 'application/json'});
  });
  await page.goto('./');
  await page.locator('[data-layer="routes"]').waitFor({state: 'attached'});
  await page.locator('#status').filter({hasText: 'Browse'}).waitFor({state: 'attached'});
}
