import test from 'node:test';
import assert from 'node:assert/strict';
import {busCard, compassWord, lineRoute, podgoricaLineByNumber} from './transit-lines.js';

test('Podgorica lines match exact live numbers and exclude other towns', () => {
  const podgoricaLine = {
    entityId: 'line/19',
    number: '19',
    sourceMemberships: ['epodgorica:line/19']
  };
  const otherTownLine = {
    entityId: 'line/other-19',
    number: '19',
    sourceMemberships: ['other-town:line/19']
  };
  const combinedLine = {
    entityId: 'line/8-53',
    number: '8|53',
    sourceMemberships: ['epodgorica:line/8-53']
  };
  const linesByNumber = podgoricaLineByNumber({lines: [otherTownLine, podgoricaLine, combinedLine]});

  assert.equal(linesByNumber.size, 2);
  assert.strictEqual(linesByNumber.get('19'), podgoricaLine);
  assert.strictEqual(linesByNumber.get('8|53'), combinedLine);
  assert.equal(linesByNumber.has('8'), false);
});

test('line routes join directions, stop variants and turns while skipping unknown stops', () => {
  const line = {entityId: 'line/19', number: '19'};
  const routes = {
    lines: [line, {entityId: 'line/other', number: '7'}],
    directions: [
      {entityId: 'direction/outbound', lineEntityId: line.entityId, headsign: 'Konik'},
      {entityId: 'direction/inbound', lineEntityId: line.entityId, headsign: 'City'},
      {entityId: 'direction/other', lineEntityId: 'line/other', headsign: 'Other town'}
    ],
    variants: [
      {
        entityId: 'variant/outbound-one',
        directionEntityId: 'direction/outbound',
        stops: ['stop/a', {turn: [19.27, 42.45]}, 'stop/missing', 'stop/b']
      },
      {entityId: 'variant/outbound-two', directionEntityId: 'direction/outbound', stops: ['stop/b', 'stop/c']},
      {entityId: 'variant/inbound', directionEntityId: 'direction/inbound', stops: ['stop/c', 'stop/a']},
      {entityId: 'variant/other', directionEntityId: 'direction/other', stops: ['stop/a', 'stop/c']}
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
    {headsign: 'Konik', stopCount: 4},
    {headsign: 'City', stopCount: 2}
  ]);
  assert.deepEqual(route.features, [
    {
      type: 'Feature',
      properties: {lineEntityId: line.entityId, colour: '#1769aa'},
      geometry: {type: 'LineString', coordinates: [[19.25, 42.44], [19.27, 42.45], [19.26, 42.44]]}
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

test('bus cards summarize a matching line, omit unknown bearings and mark missing routes', () => {
  const route = {directions: [{headsign: 'Konik', stopCount: 8}]};
  const card = busCard({
    liveLine: '19',
    line: {number: '19', name: 'L19 Konik – Blok VI'},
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
    thisBus: 'east',
    source: 'Live positions: ePodgorica. Route: ePodgorica snapshot 2026-08-03, drawn stop to stop.',
    routeKnown: true
  });

  const unchangedNameCard = busCard({
    liveLine: '19',
    line: {number: '19', name: 'Konik – Blok VI'},
    route,
    busCount: 2,
    sourceDate: '2026-08-03'
  });
  assert.equal(unchangedNameCard.title, 'Konik – Blok VI');
  assert.equal(unchangedNameCard.summary, '2 buses of this line on the map');
  assert.equal(Object.hasOwn(unchangedNameCard, 'thisBus'), false);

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