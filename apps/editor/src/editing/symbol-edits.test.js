import test from 'node:test';
import assert from 'node:assert/strict';
import {areaOf, behaviorContextOf, entryOf, sessionWith, sourceFeature} from '../../tests/session-support.mjs';
import {preparedBuilding} from '../layers/buildings/layer-buildings.js';
import {translateGeometry} from '../geometry/geometry-editing.js';
import {
  afterGestureMove,
  beginExistingEdit,
  beginGesture,
  cancelGesture,
  editTools,
  endGesture,
  withTool
} from './edit-transaction.js';
import {withDraggedSymbol, withFollowedSymbol, withSymbolInside} from './symbol-edits.js';

const outline = areaOf([19.25, 42.44], [19.252, 42.44], [19.252, 42.442], [19.25, 42.442]);
const hotel = sourceFeature('way/1', {kind: 'building', tourism: 'hotel', iconPoint: [19.251, 42.441]}, outline);
const symbolOf = ({feature}) => feature.properties.iconPoint;
const pressed = (transaction, tool) => beginGesture(withTool(transaction, tool), [20, 43]);
const draggedSymbol = (transaction, to) => withDraggedSymbol(pressed(transaction, editTools.moveSymbol), to);
const draggedBuilding = (transaction, to) =>
  endGesture(withFollowedSymbol(afterGestureMove(pressed(transaction, editTools.move), to)));

test('a symbol is dragged inside its building, stops at the wall and comes back when the drag is interrupted', () => {
  const opened = beginExistingEdit('0', hotel);
  const moved = draggedSymbol(opened, [20.0005, 43]);
  assert.deepEqual(symbolOf(moved), [19.2515, 42.441]);
  assert.deepEqual(moved.feature.geometry, outline);
  assert.deepEqual(symbolOf(withDraggedSymbol(moved, [20.005, 43])), [19.2515, 42.441], 'the wall is in the way');
  const interrupted = cancelGesture(moved);
  assert.deepEqual(symbolOf(interrupted), hotel.properties.iconPoint);
  assert.equal(interrupted.hasUnappliedEdit, false);
});

test('a place without a symbol gets one inside, and one that has it keeps its place', () => {
  const withoutSymbol = {...hotel, properties: {...hotel.properties, iconPoint: undefined}};
  const added = withSymbolInside(beginExistingEdit('0', withoutSymbol));
  assert.deepEqual(symbolOf(added), [19.251, 42.441]);
  assert.equal(added.hasUnappliedEdit, true);
  const opened = beginExistingEdit('0', hotel);
  assert.equal(withSymbolInside(opened), opened);
});

// Bug: Apply would carry the symbol along a second time, or put it back where it was in the building.
test('a building and its symbol can both be moved in one edit, in any order', () => {
  const session = sessionWith({'buildings.geojson': [hotel]});
  const context = behaviorContextOf(session);
  const opened = beginExistingEdit('0', hotel);
  const buildingFirst = draggedSymbol(draggedBuilding(opened, [20.01, 43]), [20.0005, 43]);
  const symbolFirst = draggedBuilding(endGesture(draggedSymbol(opened, [20.0005, 43])), [20.01, 43]);
  for (const {feature} of [buildingFirst, symbolFirst]) {
    const applied = preparedBuilding(feature, context, entryOf(session, 'buildings.geojson', 'way/1'));
    assert.deepEqual(applied.geometry, translateGeometry(outline, 0.01, 0));
    assert.deepEqual(applied.properties.iconPoint, [19.2615, 42.441]);
  }
});
