import test from 'node:test';
import assert from 'node:assert/strict';
import {
  busCard,
  compassWord,
  eastwardLineRuns,
  lineNumberAnchorsForLines,
  lineNumberSpacingMetresAtZoomBand,
  measureRoutePathsByLine,
  lineRoute,
  linesAtStop,
  minimumLineNumberSeparationMetresAtZoomBand,
  metresPerPixelAtZoom,
  mergeVariantPaths,
  podgoricaLineByNumber,
  stopCard,
  uprightTextRotationDegrees
} from './transit-lines.js';
import {readPinnedBusStopView, readPinnedSource} from '../../tests/pinned-data.mjs';

const podgoricaSourceMembership = {
  sourceEntityId: 'epodgorica:trip-MTlfQkFfc3ViX1QwMQ',
  sourceEntityVersion: 'sha256:a72f32bb68481ef12f4e4112f25d1a626f54cc64edab4d87cb489232879b8ce1'
};
const otherPodgoricaSourceMembership = {
  sourceEntityId: 'epodgorica:trip-MTlfQUJfc3ViX1QwMQ',
  sourceEntityVersion: 'sha256:950649bdd3f1b1460e9200918dad07bc131bb69b28ff8aeb6ef0814d9e0fda10'
};
const osmSourceMembership = {sourceEntityId: 'relation/18451041', sourceEntityVersion: 2};
const lineEntityVersion = 'sha256:1ad67c2d6cf5c2a25bb407e3ece1352b31103cbf75c2f272fc0eb4579d39d2b2';
const directionEntityVersion = 'sha256:0ecbb31a05edcdf25b4ef2c87b43de4b47837c3222aa548b1b84e60dfc754279';
const otherDirectionEntityVersion = 'sha256:1112f890e5063bac5c7f1ba2e3a81308f573b94018b549e9e7f1a8dd0be5b903';
const variantEntityVersion = 'sha256:ad766d1f5df15f9b29d4345f3a0198820249764f0a4a15fb6113fb8e84ae8d1b';
const otherVariantEntityVersion = 'sha256:16ff17dc701b4a6b1ea5809e54fa7ab64cab6943e438c523f1cf284e89c66ba8';
const osmLineEntityVersion = 'sha256:f2f8305a888d99a4f1e6cf02a5a912427a88954b089c667897996067e48cf65b';

test('Web Mercator metres per pixel reflects zoom and latitude', () => {
  assert.ok(Math.abs(metresPerPixelAtZoom(0, 10) - 76.43702828598022) < 1e-10);
  assert.ok(Math.abs(metresPerPixelAtZoom(42.44, 10) - 56.409335132683346) < 1e-10);
});

test('route-number spacing halves between adjacent zoom bands', () => {
  const band16SpacingMetres = lineNumberSpacingMetresAtZoomBand(42.44, 16, 5);
  const band17SpacingMetres = lineNumberSpacingMetresAtZoomBand(42.44, 17, 5);

  assert.equal(band17SpacingMetres, band16SpacingMetres / 2);
});

test('route-number de-duplication keeps its 40 m cap and scales down at high zoom', () => {
  assert.equal(minimumLineNumberSeparationMetresAtZoomBand(0, 12), 40);
  assert.ok(minimumLineNumberSeparationMetresAtZoomBand(0, 16) < 40);
});

test('opposite route variants on the same road merge into one drawn path', () => {
  const forwardPath = [[19, 42], [19.01, 42]];
  const reversePath = [...forwardPath].reverse();

  assert.deepEqual(mergeVariantPaths([forwardPath, reversePath]), [forwardPath]);
});

test('parallel route variants 100 metres apart remain separate paths', () => {
  const firstPath = [[19, 42], [19.01, 42]];
  const secondPath = [[19, 42.0009], [19.01, 42.0009]];

  assert.deepEqual(mergeVariantPaths([firstPath, secondPath]), [firstPath, secondPath]);
});

test('a route variant keeps its loop and drops the shared road pieces', () => {
  const sharedPath = [[0, 0], [0.01, 0]];
  const loopPath = [[0, 0], [0.004, 0], [0.004, 0.001], [0.006, 0.001], [0.006, 0], [0.01, 0]];
  const mergedPaths = mergeVariantPaths([sharedPath, loopPath]);
  const loop = mergedPaths[1];

  assert.equal(mergedPaths.length, 2);
  assert.ok(loop[0][1] > 0 && loop[0][1] < 0.0003);
  assert.ok(loop.some(([, latitude]) => latitude === 0.001));
  assert.ok(loop.at(-1)[1] > 0 && loop.at(-1)[1] < 0.0003);
});

test('a leftover route piece shorter than 30 metres is dropped', () => {
  const sharedPath = [[0, 0], [0.01, 0]];
  const shortDetour = [[0.004, 0], [0.004, 0.000323], [0.00401, 0.000323], [0.00401, 0]];

  assert.deepEqual(mergeVariantPaths([sharedPath, shortDetour]), [sharedPath]);
});

test('route label rotation is normalized to keep text upright', () => {
  const angles = [0, 45, 90, 135, 180, 225, 270, 315];

  assert.deepEqual(angles.map(uprightTextRotationDegrees), [0, 45, 90, -45, 0, 45, -90, -45]);
});

test('line number anchor rotation follows the road in either direction', () => {
  const forwardPath = [[0, 0], [0.001, 0.001]];
  const reversePath = [...forwardPath].reverse();
  const forwardAnchors = lineNumberAnchorsForLines(measureRoutePathsByLine([[forwardPath]]), 250, 40);
  const reverseAnchors = lineNumberAnchorsForLines(measureRoutePathsByLine([[reversePath]]), 250, 40);

  assert.equal(forwardAnchors.length, 1);
  assert.equal(reverseAnchors.length, 1);
  assert.ok(Math.abs(forwardAnchors[0].textRotationDegrees + 45) < 0.01);
  assert.equal(reverseAnchors[0].textRotationDegrees, forwardAnchors[0].textRotationDegrees);
});

test('line number anchors stay stable when a route direction reverses', () => {
  const forwardPath = [[0, 0], [0, 0.005], [0, 0.01]];
  const reversePath = [...forwardPath].reverse();
  const forwardAnchors = lineNumberAnchorsForLines(measureRoutePathsByLine([[forwardPath]]), 250, 40);
  const reverseAnchors = lineNumberAnchorsForLines(measureRoutePathsByLine([[reversePath]]), 250, 40);

  assert.deepEqual(
    reverseAnchors.map(({coordinates}) => coordinates),
    forwardAnchors.map(({coordinates}) => coordinates)
  );
});

test('a route shorter than the spacing gets one anchor at its midpoint', () => {
  const routeCoordinates = [[0, 0], [0, 0.001]];
  const anchors = lineNumberAnchorsForLines(measureRoutePathsByLine([[routeCoordinates]]), 250, 40);

  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].coordinates[0], 0);
  assert.ok(Math.abs(anchors[0].coordinates[1] - 0.0005) < 1e-12);
});

test('identical lines take turns keeping anchors separated by the minimum distance', () => {
  const routeCoordinates = [[0, 0], [0.01, 0]];
  const routePathsByLine = measureRoutePathsByLine([[routeCoordinates], [routeCoordinates]]);
  const anchors = lineNumberAnchorsForLines(routePathsByLine, 250, 40);
  const firstFourAnchors = anchors.slice(0, 4);

  assert.deepEqual(firstFourAnchors.map(({lineIndex}) => lineIndex), [0, 1, 0, 1]);
  for (let anchorIndex = 0; anchorIndex < firstFourAnchors.length - 1; anchorIndex++) {
    const currentLongitude = firstFourAnchors[anchorIndex].coordinates[0];
    const nextLongitude = firstFourAnchors[anchorIndex + 1].coordinates[0];
    assert.ok((nextLongitude - currentLongitude) * 111_195 >= 40);
  }
});

test('identical routes share evenly phased anchors on both sides of the selected point', () => {
  const lineCount = 5;
  const spacingMetres = lineNumberSpacingMetresAtZoomBand(0, 16, lineCount);
  const routeCoordinates = [[0, 0], [0.006, 0]];
  const preferredAnchorCoordinate = [0.003, 0];
  const lineCoordinatesByLine = Array.from({length: lineCount}, () => [routeCoordinates]);
  const measuredRoutePathsByLine = measureRoutePathsByLine(lineCoordinatesByLine);
  const anchors = lineNumberAnchorsForLines(
    measuredRoutePathsByLine,
    spacingMetres,
    minimumLineNumberSeparationMetresAtZoomBand(0, 16),
    preferredAnchorCoordinate
  );
  const anchorsByRoutePosition = [...anchors].sort((firstAnchor, secondAnchor) =>
    firstAnchor.coordinates[0] - secondAnchor.coordinates[0]
  );
  const anchorCountsByLine = Array(lineCount).fill(0);
  const metresPerLongitudeDegree = 6371008.8 * Math.PI / 180;

  for (const {lineIndex, ringIndex, coordinates} of anchors) {
    anchorCountsByLine[lineIndex]++;
    const distanceFromPreferredAnchorMetres = Math.abs(
      (coordinates[0] - preferredAnchorCoordinate[0]) * metresPerLongitudeDegree
    );
    const expectedLineOffsetMetres = lineIndex * spacingMetres / lineCount;
    const expectedRingIndex = Math.round(
      (distanceFromPreferredAnchorMetres - expectedLineOffsetMetres) / spacingMetres
    );

    assert.ok(Number.isInteger(ringIndex));
    assert.ok(ringIndex === expectedRingIndex);
    assert.ok(expectedRingIndex >= 0);
    assert.ok(Math.abs(
      distanceFromPreferredAnchorMetres - expectedRingIndex * spacingMetres - expectedLineOffsetMetres
    ) < 0.1, `line ${lineIndex} anchor must use its ring phase`);
  }

  assert.ok(Math.max(...anchorCountsByLine) - Math.min(...anchorCountsByLine) <= 1);
  assert.ok(anchors.some(({coordinates}) => coordinates[0] < preferredAnchorCoordinate[0]));
  assert.ok(anchors.some(({coordinates}) => coordinates[0] > preferredAnchorCoordinate[0]));
  for (let anchorIndex = 1; anchorIndex < anchorsByRoutePosition.length; anchorIndex++) {
    assert.notEqual(
      anchorsByRoutePosition[anchorIndex - 1].lineIndex,
      anchorsByRoutePosition[anchorIndex].lineIndex,
      'consecutive anchors on the shared street must belong to different lines'
    );
  }
});

test('a partly shared route keeps anchors on its own unshared path', () => {
  const sharedRoute = [[0, 0], [0.01, 0]];
  const branchingRoute = [[0, 0], [0.005, 0], [0.005, 0.01]];
  const anchors = lineNumberAnchorsForLines(
    measureRoutePathsByLine([[sharedRoute], [branchingRoute]]),
    250,
    40,
    [0.005, 0]
  );
  const branchingRouteAnchors = anchors.filter(({lineIndex}) => lineIndex === 1);

  assert.ok(branchingRouteAnchors.some(({coordinates}) =>
    Math.abs(coordinates[0] - 0.005) < 1e-8 && coordinates[1] > 0.0005
  ), 'the branching line must keep a label on its unshared segment');
  assert.ok(branchingRouteAnchors.every(({coordinates}) =>
    (Math.abs(coordinates[1]) < 1e-8 && coordinates[0] <= 0.005 + 1e-8) ||
    (Math.abs(coordinates[0] - 0.005) < 1e-8 && coordinates[1] >= -1e-8)
  ), 'the branching line labels must remain on its own route');
});

test('route variants take turns contributing candidates before either repeats', () => {
  const firstVariant = [[0, 0], [0.01, 0]];
  const secondVariant = [[1, 1], [1.01, 1]];
  const measuredRoutePathsByLine = measureRoutePathsByLine([[firstVariant, secondVariant]]);
  const anchors = lineNumberAnchorsForLines(measuredRoutePathsByLine, 250, 40);

  assert.deepEqual(
    anchors.slice(0, 4).map(({coordinates}) => coordinates[0] < 0.5 ? 'first variant' : 'second variant'),
    ['first variant', 'second variant', 'first variant', 'second variant']
  );
});

test('selected feature coordinates phase each line from the shared anchor', () => {
  const routeCoordinates = [[0, 0], [0.01, 0]];
  const preferredAnchorCoordinate = [0.005, 0];
  const measuredRoutePathsByLine = measureRoutePathsByLine([[routeCoordinates], [routeCoordinates]]);
  const anchors = lineNumberAnchorsForLines(
    measuredRoutePathsByLine,
    250,
    40,
    preferredAnchorCoordinate
  );
  const firstTwoAnchors = anchors.slice(0, 2);

  assert.deepEqual(firstTwoAnchors.map(({lineIndex}) => lineIndex), [0, 1]);
  assert.ok(Math.abs(firstTwoAnchors[0].coordinates[0] - preferredAnchorCoordinate[0]) < 1e-8);
  assert.ok(Math.abs(
    Math.abs(firstTwoAnchors[1].coordinates[0] - preferredAnchorCoordinate[0]) * 111_195 - 125
  ) < 1);
});

test('a route that turns west is split into eastward runs', () => {
  const runs = eastwardLineRuns([[19, 42], [19.0061, 42], [19, 42]]);

  assert.deepEqual(runs, [
    [[19, 42], [19.0061, 42]],
    [[19, 42], [19.0061, 42]]
  ]);
});

test('north-going paths keep one run through small east-west wiggles', () => {
  const lineCoordinates = [
    [19, 42],
    [19.000024, 42.0001],
    [19, 42.0002],
    [19.000024, 42.0003],
    [19, 42.0004]
  ];

  assert.deepEqual(eastwardLineRuns(lineCoordinates), [lineCoordinates]);
});

test('direction runs shorter than 60 metres merge into their neighbour', () => {
  const longitudeDegreesPerMetre = 1 / 111_195;
  const lineCoordinates = [
    [0, 0],
    [100 * longitudeDegreesPerMetre, 0],
    [80 * longitudeDegreesPerMetre, 0],
    [180 * longitudeDegreesPerMetre, 0]
  ];
  const runs = eastwardLineRuns(lineCoordinates);

  assert.equal(runs.length, 2);
  assert.deepEqual(runs, [lineCoordinates.slice(0, 3), lineCoordinates.slice(2)]);
});

test('a short leading direction run joins its only neighbour', () => {
  const longitudeDegreesPerMetre = 1 / 111_195;
  const lineCoordinates = [
    [20 * longitudeDegreesPerMetre, 0],
    [0, 0],
    [100 * longitudeDegreesPerMetre, 0]
  ];

  assert.deepEqual(eastwardLineRuns(lineCoordinates), [lineCoordinates]);
});

test('a short trailing direction run joins its only neighbour', () => {
  const longitudeDegreesPerMetre = 1 / 111_195;
  const lineCoordinates = [
    [0, 0],
    [100 * longitudeDegreesPerMetre, 0],
    [80 * longitudeDegreesPerMetre, 0]
  ];

  assert.deepEqual(eastwardLineRuns(lineCoordinates), [lineCoordinates]);
});

test('a lone short path retains all its coordinates', () => {
  const longitudeDegreesPerMetre = 1 / 111_195;
  const lineCoordinates = [[0, 0], [10 * longitudeDegreesPerMetre, 0]];

  assert.deepEqual(eastwardLineRuns(lineCoordinates), [lineCoordinates]);
});

test('opposite variants on one street are both oriented eastward', () => {
  const forwardRun = eastwardLineRuns([[19, 42], [19.01, 42]]);
  const reverseRun = eastwardLineRuns([[19.01, 42], [19, 42]]);

  assert.deepEqual(reverseRun, forwardRun);
});

test('Podgorica lines match exact live numbers and exclude other towns', () => {
  const podgoricaLine = {
    entityId: 'line/19',
    entityVersion: lineEntityVersion,
    name: 'L19 Konik – Blok VI',
    network: 'bus',
    number: '19',
    sourceMemberships: [otherPodgoricaSourceMembership, podgoricaSourceMembership]
  };
  const otherTownLine = {
    entityId: 'line/other-19',
    entityVersion: osmLineEntityVersion,
    name: 'L19 Other town',
    network: 'bus',
    number: '19',
    sourceMemberships: [osmSourceMembership]
  };
  const combinedLine = {
    entityId: 'line/8-53',
    entityVersion: lineEntityVersion,
    name: 'L8|53',
    network: 'bus',
    number: '8|53',
    sourceMemberships: [otherPodgoricaSourceMembership]
  };
  const linesByNumber = podgoricaLineByNumber({lines: [podgoricaLine, otherTownLine, combinedLine]});

  assert.equal(linesByNumber.size, 2);
  assert.strictEqual(linesByNumber.get('19'), podgoricaLine);
  assert.strictEqual(linesByNumber.get('8|53'), combinedLine);
  assert.equal(linesByNumber.has('8'), false);
});

test('pinned transit data resolves line 19 and does not let OSM line 1 shadow Podgorica', () => {
  const routes = JSON.parse(readPinnedSource('transit-routes.json'));
  const stopFeatures = readPinnedBusStopView();
  const line19 = routes.lines.find(line => line.number === '19');
  assert.ok(line19, 'pinned transit routes must include line 19');
  assert.ok(line19.name.startsWith('L19'), 'line 19 name must use its published prefix');

  const lineOneRecords = routes.lines.filter(line => line.number === '1');
  const podgoricaLineOne = lineOneRecords.find(line =>
    line.sourceMemberships.some(membership => membership.sourceEntityId.startsWith('epodgorica:'))
  );
  const osmOnlyLineOne = lineOneRecords.find(line =>
    line.sourceMemberships.length > 0 &&
    line.sourceMemberships.every(membership => membership.sourceEntityId.startsWith('relation/'))
  );
  assert.ok(podgoricaLineOne, 'pinned transit routes must include Podgorica line 1');
  assert.ok(osmOnlyLineOne, 'pinned transit routes must include an OSM-only line 1');

  const linesByNumber = podgoricaLineByNumber(routes);
  assert.strictEqual(linesByNumber.get('19'), line19);
  assert.strictEqual(linesByNumber.get('1'), podgoricaLineOne);
  assert.notStrictEqual(linesByNumber.get('1'), osmOnlyLineOne);

  const stopsByEntityId = new Map(stopFeatures.features.map(stopFeature => [stopFeature.properties.entityId, stopFeature]));
  const route = lineRoute(line19, routes, stopsByEntityId);
  const hasDrawableRoute = route.features.some(feature =>
    feature.geometry.type === 'LineString' && feature.geometry.coordinates.length >= 2
  );
  assert.ok(hasDrawableRoute, 'line 19 route must include a LineString with at least two coordinates');
});

test('lines at a stop follow variant membership and sort Podgorica numbers naturally', () => {
  const lines = [
    {entityId: 'line/19', number: '19', sourceMemberships: [podgoricaSourceMembership]},
    {entityId: 'line/2', number: '2', sourceMemberships: [otherPodgoricaSourceMembership]},
    {entityId: 'line/8-53', number: '8|53', sourceMemberships: [podgoricaSourceMembership]},
    {entityId: 'line/osm', number: '1', sourceMemberships: [osmSourceMembership]}
  ];
  const routes = {
    lines,
    directions: [
      {entityId: 'direction/19', lineEntityId: 'line/19'},
      {entityId: 'direction/2', lineEntityId: 'line/2'},
      {entityId: 'direction/8-53', lineEntityId: 'line/8-53'},
      {entityId: 'direction/osm', lineEntityId: 'line/osm'}
    ],
    variants: [
      {directionEntityId: 'direction/19', stops: ['stop/shared', 'stop/other']},
      {directionEntityId: 'direction/19', stops: ['stop/shared']},
      {directionEntityId: 'direction/2', stops: ['stop/shared']},
      {directionEntityId: 'direction/8-53', stops: ['stop/shared']},
      {directionEntityId: 'direction/osm', stops: ['stop/shared']}
    ]
  };

  assert.deepEqual(linesAtStop(routes, 'stop/shared').map(line => line.number), ['2', '8|53', '19']);
  assert.deepEqual(linesAtStop(routes, 'stop/not-served'), []);
});

test('pinned stop 500 is served by line 19', () => {
  const routes = JSON.parse(readPinnedSource('transit-routes.json'));

  assert.deepEqual(linesAtStop(routes, 'epodgorica:500').map(line => line.number), ['19']);
});

test('line routes use street paths when present and stop geometry for pathless variants', () => {
  const line = {
    entityId: 'line/19',
    entityVersion: lineEntityVersion,
    name: 'L19 Konik – Blok VI',
    network: 'bus',
    number: '19',
    sourceMemberships: [otherPodgoricaSourceMembership, podgoricaSourceMembership]
  };
  const routes = {
    lines: [line, {
      entityId: 'line/other',
      entityVersion: osmLineEntityVersion,
      name: 'L7 Other town',
      network: 'bus',
      number: '7',
      sourceMemberships: [osmSourceMembership]
    }],
    directions: [
      {
        entityId: 'direction/outbound',
        entityVersion: directionEntityVersion,
        sourceMemberships: [podgoricaSourceMembership],
        lineEntityId: line.entityId,
        headsign: 'Blok VI – Konik'
      },
      {
        entityId: 'direction/inbound',
        entityVersion: otherDirectionEntityVersion,
        sourceMemberships: [otherPodgoricaSourceMembership],
        lineEntityId: line.entityId,
        headsign: 'Konik – Blok VI'
      },
      {
        entityId: 'direction/other',
        entityVersion: directionEntityVersion,
        sourceMemberships: [osmSourceMembership],
        lineEntityId: 'line/other',
        headsign: 'Other town'
      }
    ],
    variants: [
      {
        entityId: 'variant/outbound-one',
        entityVersion: variantEntityVersion,
        sourceMemberships: [podgoricaSourceMembership],
        directionEntityId: 'direction/outbound',
        stops: ['stop/a', {turn: [19.27, 42.45]}, 'stop/missing', 'stop/b'],
        path: [[19.25, 42.44], [19.251, 42.441], [19.26, 42.44]]
      },
      {
        entityId: 'variant/outbound-two',
        entityVersion: variantEntityVersion,
        sourceMemberships: [podgoricaSourceMembership],
        directionEntityId: 'direction/outbound',
        stops: ['stop/b', 'stop/c']
      },
      {
        entityId: 'variant/inbound',
        entityVersion: otherVariantEntityVersion,
        sourceMemberships: [otherPodgoricaSourceMembership],
        directionEntityId: 'direction/inbound',
        stops: ['stop/c', 'stop/a']
      },
      {
        entityId: 'variant/other',
        entityVersion: variantEntityVersion,
        sourceMemberships: [osmSourceMembership],
        directionEntityId: 'direction/other',
        stops: ['stop/a', 'stop/c']
      }
    ]
  };
  const stopsByEntityId = new Map([
    ['stop/a', {geometry: {coordinates: [19.25, 42.44]}}],
    ['stop/b', {geometry: {coordinates: [19.26, 42.44]}}],
    ['stop/c', {geometry: {coordinates: [19.27, 42.44]}}]
  ]);

  const route = lineRoute(line, routes, stopsByEntityId);

  assert.equal(route.colour, '#1769aa');
  assert.deepEqual(route.directions, [
    {headsign: 'Blok VI – Konik', stopCount: 4},
    {headsign: 'Konik – Blok VI', stopCount: 2}
  ]);
  assert.deepEqual(route.features, [
    {
      type: 'Feature',
      properties: {lineEntityId: line.entityId, colour: '#1769aa'},
      geometry: {type: 'LineString', coordinates: [[19.25, 42.44], [19.251, 42.441], [19.26, 42.44]]}
    },
    {
      type: 'Feature',
      properties: {lineEntityId: line.entityId, colour: '#1769aa'},
      geometry: {type: 'LineString', coordinates: [[19.26, 42.44], [19.27, 42.44]]}
    },
    {
      type: 'Feature',
      properties: {lineEntityId: line.entityId, colour: '#1769aa'},
      geometry: {type: 'LineString', coordinates: [[19.27, 42.44], [19.25, 42.44]]}
    }
  ]);
  assert.equal(route.hasStreetPathForEveryVariant, false);
  assert.deepEqual(route.stopIds, new Set(['stop/a', 'stop/b', 'stop/missing', 'stop/c']));
});

test('compass words cover eight sectors and their north boundary', () => {
  assert.deepEqual(
    [0, 45, 90, 135, 180, 225, 270, 315].map(compassWord),
    ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west']
  );
  assert.equal(compassWord(22.4), 'north');
  assert.equal(compassWord(22.5), 'north-east');
  assert.equal(compassWord(337.5), 'north');
  assert.equal(compassWord(359.9), 'north');
  assert.equal(compassWord(undefined), undefined);
});

test('bus cards use street-path attribution only when every route variant has a path', () => {
  const route = {directions: [{headsign: 'Konik', stopCount: 8}]};
  const line = {
    entityId: 'line/19',
    entityVersion: lineEntityVersion,
    name: 'L19 Konik – Blok VI',
    network: 'bus',
    number: '19',
    sourceMemberships: [otherPodgoricaSourceMembership, podgoricaSourceMembership]
  };
  const card = busCard({
    liveLine: '19',
    line,
    route,
    busCount: 1,
    bearing: 90,
    sourceDate: '2026-08-03'
  });

  assert.deepEqual(card, {
    eyebrow: 'Bus · line 19',
    title: 'Konik – Blok VI',
    summary: '1 bus of this line on the map',
    directions: [{headsign: 'Konik', stopCount: 8}],
    vehicleHeading: 'east',
    source: 'Live positions: ePodgorica. Route: ePodgorica snapshot 2026-08-03, drawn stop to stop.',
    routeKnown: true
  });

  const streetPathCard = busCard({
    liveLine: '19',
    line,
    route: {...route, hasStreetPathForEveryVariant: true},
    busCount: 1,
    sourceDate: '2026-08-03'
  });
  assert.equal(
    streetPathCard.source,
    'Live positions: ePodgorica. Route: ePodgorica snapshot 2026-08-03, path along the streets: OpenStreetMap routing.'
  );

  const unchangedNameCard = busCard({
    liveLine: '19',
    line: {...line, name: 'Konik – Blok VI'},
    route,
    busCount: 2,
    sourceDate: '2026-08-03'
  });
  assert.equal(unchangedNameCard.title, 'Konik – Blok VI');
  assert.equal(unchangedNameCard.summary, '2 buses of this line on the map');
  assert.equal(Object.hasOwn(unchangedNameCard, 'vehicleHeading'), false);

  const unmatchedCard = busCard({
    liveLine: '8|53',
    line: null,
    route: null,
    busCount: 2,
    sourceDate: '2026-08-03'
  });
  assert.equal(unmatchedCard.routeKnown, false);
  assert.deepEqual(unmatchedCard.directions, []);
  assert.equal(unmatchedCard.summary, '2 buses of this line on the map');
});

test('bus cards show street-path attribution without a selected bus', () => {
  const line = {number: '19', name: 'L19 Konik – Blok VI'};
  const card = busCard({
    line,
    route: {directions: [{headsign: 'Konik', stopCount: 8}], hasStreetPathForEveryVariant: true},
    busCount: 2,
    sourceDate: '2026-08-03'
  });

  assert.equal(card.eyebrow, 'Line 19');
  assert.equal(card.title, 'Konik – Blok VI');
  assert.equal(card.summary, '2 buses on the map');
  assert.equal(Object.hasOwn(card, 'vehicleHeading'), false);
  assert.equal(
    card.source,
    'Live positions: ePodgorica. Route: ePodgorica snapshot 2026-08-03, path along the streets: OpenStreetMap routing.'
  );
});

test('stop cards show street-path attribution only when every displayed variant has a path', () => {
  const stop = {properties: {name: 'Central stop'}};
  const card = stopCard({
    stop,
    lines: [
      {
        line: {number: '2', name: 'L2 Center'},
        route: {colour: '#123456', hasStreetPathForEveryVariant: true},
        busCount: 1
      },
      {line: {number: '19', name: 'L19 Konik – Blok VI'}, route: {colour: '#abcdef'}, busCount: 3}
    ],
    sourceDate: '2026-10-18'
  });

  assert.equal(card.eyebrow, 'Bus stop');
  assert.equal(card.title, 'Central stop');
  assert.deepEqual(card.chips, [
    {number: '2', colour: '#123456'},
    {number: '19', colour: '#abcdef'}
  ]);
  assert.deepEqual(card.sections.map(section => section.lineNumber), ['2', '19']);
  assert.deepEqual(card.sections.map(section => [section.heading, section.rows[0].value]), [
    ['Center', '1 bus on the map'],
    ['Konik – Blok VI', '3 buses on the map']
  ]);
  assert.equal(
    card.source,
    'Stop: ePodgorica snapshot 2026-10-18. Live positions: ePodgorica. No timetable or arrival times.'
  );

  const emptyCard = stopCard({stop, lines: [], sourceDate: '2026-10-18'});
  assert.equal(emptyCard.subtitle, 'No lines in the route data stop here.');
  assert.deepEqual(emptyCard.chips, []);
  assert.deepEqual(emptyCard.sections, []);
  assert.equal(
    emptyCard.source,
    'Stop: ePodgorica snapshot 2026-10-18. Live positions: ePodgorica. No timetable or arrival times.'
  );

  const streetPathCard = stopCard({
    stop,
    lines: [
      {
        line: {number: '2', name: 'L2 Center'},
        route: {colour: '#123456', hasStreetPathForEveryVariant: true},
        busCount: 1
      }
    ],
    sourceDate: '2026-10-18'
  });
  assert.equal(
    streetPathCard.source,
    'Stop: ePodgorica snapshot 2026-10-18. Live positions: ePodgorica. Route: ePodgorica snapshot 2026-10-18, path along the streets: OpenStreetMap routing. No timetable or arrival times.'
  );
});

test('a stop card names the source carried by its stop ID', () => {
  const sourceDate = '2026-10-18';
  const snapshotCard = stopCard({
    stop: {properties: {entityId: 'epodgorica:129', name: 'Pozorište (B)'}},
    lines: [],
    sourceDate
  });
  const openStreetMapCard = stopCard({
    stop: {properties: {entityId: 'node/1234', name: 'Map stop'}},
    lines: [],
    sourceDate
  });

  assert.equal(
    snapshotCard.source,
    'Stop: ePodgorica snapshot 2026-10-18. Live positions: ePodgorica. No timetable or arrival times.'
  );
  assert.equal(
    openStreetMapCard.source,
    'Stop: OpenStreetMap. Live positions: ePodgorica. No timetable or arrival times.'
  );
});