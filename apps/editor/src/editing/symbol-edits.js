// The symbol of an area during an edit: put on the map, moved by itself, and taken along when the area is dragged. The
// importer refuses a symbol outside of its area, so it never leaves it.
import {symbolPoint, withSymbolAt} from '../geometry/area-symbol.js';
import {followedPoint, isOnArea, placeInside} from '../layers/buildings/moved-shapes.js';
import {afterGestureMove, withMovedSymbol} from './edit-transaction.js';

// A symbol that is not there yet, or that a removed corner left outside, gets a place in the middle.
export function withSymbolInside(transaction) {
  const {feature} = transaction;
  const symbol = symbolPoint(feature);
  const isInside = symbol && isOnArea(symbol, feature.geometry);
  return isInside ? transaction : withMovedSymbol(transaction, placeInside(feature.geometry));
}

// A drag past the wall stops there.
export function withDraggedSymbol(transaction, coordinate) {
  const moved = afterGestureMove(transaction, coordinate);
  return isOnArea(symbolPoint(moved.feature), moved.feature.geometry) ? moved : transaction;
}

// The symbol of a dragged area goes along, so that it is seen where it will be and can be moved on from there.
export function withFollowedSymbol(transaction) {
  const {feature, gesture} = transaction;
  const {startFeature} = gesture;
  const startSymbol = symbolPoint(startFeature);
  if (!startSymbol) return transaction;
  const symbol = followedPoint(startSymbol, startFeature.geometry, feature.geometry);
  return {...transaction, feature: withSymbolAt(feature, symbol)};
}
