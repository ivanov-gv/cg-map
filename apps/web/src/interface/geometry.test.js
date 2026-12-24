import test from 'node:test';
import assert from 'node:assert/strict';
import {searchBounds} from '../search/search-state.js';
import {
  doesCardReachLocateColumn,
  framePadding,
  freeMapAreas,
  isInFocusZone,
  isOnUncoveredMap,
  uncoveredMapArea,
  uncoveredMapOffset
} from './geometry.js';

test('a point is on the uncovered map beside the map buttons, but not under the header or a card', () => {
  const header = {left: 12, right: 400, top: 12, bottom: 60};
  const phone = {width: 412, height: 840, headerBottom: 60, header, details: {left: 0, right: 412, top: 600, bottom: 840}};
  const cases = [
    [{x: 206, y: 300}, true],
    [{x: 400, y: 300}, true],
    [{x: 206, y: 40}, false],
    [{x: 206, y: 700}, false],
    [{x: 500, y: 300}, false]
  ];
  for (const [point, isUncovered] of cases) assert.equal(isOnUncoveredMap(point, phone), isUncovered, `${point.x}, ${point.y}`);
  // On a cover screen the header is only a menu button in the corner.
  const cover = {width: 340, height: 250, headerBottom: 54, header: {left: 8, right: 56, top: 8, bottom: 54}};
  assert.equal(isOnUncoveredMap({x: 200, y: 40}, cover), true);
  assert.equal(isOnUncoveredMap({x: 30, y: 40}, cover), false);
  const desktopCard = {left: 20, right: 600, top: 500, bottom: 780};
  assert.equal(isOnUncoveredMap({x: 900, y: 700}, {width: 1200, height: 800, details: desktopCard, coversBottom: false}), true);
});

test('search target stays below bubble and above keyboard without changing the map container', () => {
  for (const visibleHeight of [840, 420]) {
    const bounds = searchBounds({height: visibleHeight, top: 25});
    const searchBottom = bounds.top + bounds.maxHeight;
    const offset = uncoveredMapOffset({
      width: 412,
      height: 840,
      visibleTop: 25,
      visibleHeight,
      headerBottom: 91,
      searchBottom
    });
    const point = [206 + offset[0], 420 + offset[1]];
    assert.ok(point[0] > 16 && point[0] < 340);
    assert.ok(point[1] > searchBottom);
    assert.ok(point[1] < visibleHeight + 25 - 20);
  }
});

test('a framed route keeps clear of the search bar, the map buttons and the card', () => {
  const phone = {width: 412, height: 840, headerBottom: 66, details: {top: 480}};
  assert.deepEqual(framePadding(phone, 10), {left: 26, right: 82, top: 92, bottom: 386});
});

test('on a cover screen a route is framed beside the menu button, not in the strip below it', () => {
  const cover = {width: 340, height: 250, headerBottom: 54, cornerMenuRight: 56, details: {top: 131}};
  const {left, top, bottom} = framePadding(cover, 18);
  assert.ok(left > cover.cornerMenuRight);
  assert.ok(cover.height - top - bottom >= 60);
});

test('selected point stays above the phone and desktop details cards', () => {
  const phone = uncoveredMapOffset({
    width: 412,
    height: 840,
    headerBottom: 66,
    details: {top: 480}
  });
  assert.ok(420 + phone[1] > 82 && 420 + phone[1] < 464);
  const desktop = uncoveredMapOffset({
    width: 1280,
    height: 800,
    headerBottom: 74,
    dockRight: 400,
    details: {left: 420, right: 1420, top: 528, bottom: 780},
    coversBottom: false
  });
  assert.ok(640 + desktop[0] > 416 && 640 + desktop[0] < 1208);
  assert.ok(400 + desktop[1] > 90 && 400 + desktop[1] < 484);
});

test('focus zone is the inner 75% of the uncovered map width and height', () => {
  const area = {left: 100, right: 500, top: 200, bottom: 600};
  const inside = [
    {x: 300, y: 400},
    {x: 150, y: 250},
    {x: 450, y: 550}
  ];
  const outside = [
    {x: 149, y: 400},
    {x: 451, y: 400},
    {x: 300, y: 249},
    {x: 300, y: 551}
  ];
  for (const point of inside) assert.equal(isInFocusZone(point, area), true, JSON.stringify(point));
  for (const point of outside) assert.equal(isInFocusZone(point, area), false, JSON.stringify(point));
});

test('a place under a panel is never inside the focus zone', () => {
  const phone = uncoveredMapArea({
    width: 412,
    height: 840,
    headerBottom: 66,
    searchBottom: 420,
    details: {top: 742}
  });
  assert.equal(isInFocusZone({x: 178, y: 300}, phone), false, 'under the results');
  assert.equal(isInFocusZone({x: 178, y: 790}, phone), false, 'under the card');
  assert.equal(isInFocusZone({x: 178, y: 580}, phone), true);
  const desktop = uncoveredMapArea({
    width: 1280,
    height: 800,
    headerBottom: 74,
    dockRight: 400,
    details: {left: 420, right: 1420, top: 528, bottom: 780},
    coversBottom: false
  });
  assert.equal(isInFocusZone({x: 200, y: 400}, desktop), false, 'under the dock');
  assert.equal(isInFocusZone({x: 600, y: 700}, desktop), false, 'under the card');
  assert.equal(isInFocusZone({x: 1000, y: 400}, desktop), true);
});

test('a floating desktop card is an obstacle rather than a bottom-wide cut', () => {
  const geometry = {
    width: 1440,
    height: 900,
    headerBottom: 96,
    details: {left: 220, right: 1220, top: 628, bottom: 880},
    coversBottom: false
  };
  const area = uncoveredMapArea(geometry);
  assert.equal(area.bottom, 880, 'the map below the card is still available beside it');
  assert.equal(isInFocusZone({x: 900, y: 650}, area), false, 'under the card');
  assert.equal(isInFocusZone({x: 120, y: 700}, area), true, 'beside the card');
  assert.equal(isInFocusZone({x: 900, y: 300}, area), true);
  assert.ok(uncoveredMapOffset(geometry)[1] < 0, 'camera aims above the card');
});

test('free map areas partition around the floating card without overlap', () => {
  const area = uncoveredMapArea({
    width: 1440,
    height: 900,
    headerBottom: 96,
    details: {left: 220, right: 1220, top: 628, bottom: 880},
    coversBottom: false
  });
  assert.deepEqual(freeMapAreas(area), [
    {left: 16, right: 1368, top: 112, bottom: 612},
    {left: 16, right: 204, top: 612, bottom: 880},
    {left: 1236, right: 1368, top: 612, bottom: 880}
  ]);
});

test('framing keeps entrance markers above a floating card', () => {
  const area = uncoveredMapArea({
    width: 900,
    height: 400,
    headerBottom: 96,
    searchBottom: 195,
    details: {left: 20, right: 880, top: 211, bottom: 380},
    coversBottom: false
  });
  assert.equal(area.framingBottom, 195);
  assert.ok(area.framingBottom < area.bottom);
});

test('a card covering every free map rectangle still gives the camera a finite offset', () => {
  const geometry = {
    width: 900,
    height: 400,
    headerBottom: 96,
    searchBottom: 195,
    details: {left: 20, right: 880, top: 211, bottom: 380},
    coversBottom: false
  };
  const area = uncoveredMapArea(geometry);
  assert.deepEqual(freeMapAreas(area), []);
  assert.deepEqual(uncoveredMapOffset(geometry), [
    (area.left + area.right) / 2 - geometry.width / 2,
    (area.top + area.bottom) / 2 - geometry.height / 2
  ]);
});

test('locate clearance follows the card column, not the card height', () => {
  const locateBox = {left: 1370, right: 1410};
  assert.equal(doesCardReachLocateColumn({left: 220, right: 1220}, locateBox), false);
  assert.equal(doesCardReachLocateColumn({left: 420, right: 1420}, locateBox), true);
  assert.equal(doesCardReachLocateColumn(null, locateBox), false);
});
