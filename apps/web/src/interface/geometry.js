// Map geometry is derived from panel rectangles, never stored as a separate override.
// Each function returns a value; only the interface shell reads the DOM to supply the rectangles.

// A phone card reaches the screen edge and shortens the map. A desktop card floats inside it as an obstacle.
const CARD_CLEARANCE_PIXELS = 16;

// The part of the map no panel covers, in map container pixels.
export function uncoveredMapArea({
  width,
  height,
  visibleTop = 0,
  visibleHeight = height,
  headerBottom = 0,
  searchBottom = 0,
  dockRight = 0,
  details = null,
  coversBottom = true
}) {
  let left = Math.max(16, dockRight ? dockRight + 16 : 0);
  const right = width - 72;
  let top = Math.max(visibleTop + 16, headerBottom + 16, searchBottom + 16);
  let bottom = Math.min(height - 20, visibleTop + visibleHeight - 20);
  const obstacles = [];
  if (details) {
    if (coversBottom) bottom = Math.min(bottom, details.top - CARD_CLEARANCE_PIXELS);
    else
      obstacles.push({
        left: details.left - CARD_CLEARANCE_PIXELS,
        right: details.right + CARD_CLEARANCE_PIXELS,
        top: details.top - CARD_CLEARANCE_PIXELS,
        bottom: details.bottom + CARD_CLEARANCE_PIXELS
      });
  }
  // Even when the card floats, framed entrances must stay above it rather than merely inside the map.
  const framingBottom = details ? Math.min(bottom, details.top - CARD_CLEARANCE_PIXELS) : bottom;
  left = Math.min(left, Math.max(16, right - 40));
  top = Math.min(top, Math.max(visibleTop + 16, bottom - 40));
  return {left, right, top, bottom, framingBottom, obstacles};
}

// Returns the uncovered area as the padding MapLibre keeps clear around framed content, with a margin on every side.
// On a cover screen the header is only a menu button in the corner. Content is framed beside it: below it, the free area
// is too low for a readable route.
export function framePadding(geometry, marginPixels) {
  const {width, height, cornerMenuRight = 0} = geometry;
  const framedGeometry = cornerMenuRight ? {...geometry, headerBottom: 0, dockRight: cornerMenuRight} : geometry;
  const {left, right, top, framingBottom} = uncoveredMapArea(framedGeometry);
  return {
    left: left + marginPixels,
    right: width - right + marginPixels,
    top: top + marginPixels,
    bottom: height - framingBottom + marginPixels
  };
}

// Split one free rectangle where an obstacle crosses it: above, below, left and right of the obstacle.
function splitAroundObstacle(area, obstacle) {
  const leftEdge = Math.max(area.left, obstacle.left);
  const rightEdge = Math.min(area.right, obstacle.right);
  const topEdge = Math.max(area.top, obstacle.top);
  const bottomEdge = Math.min(area.bottom, obstacle.bottom);
  if (leftEdge >= rightEdge || topEdge >= bottomEdge) return [area];
  const pieces = [];
  if (area.top < topEdge) pieces.push({left: area.left, right: area.right, top: area.top, bottom: topEdge});
  if (bottomEdge < area.bottom) pieces.push({left: area.left, right: area.right, top: bottomEdge, bottom: area.bottom});
  if (area.left < leftEdge) pieces.push({left: area.left, right: leftEdge, top: topEdge, bottom: bottomEdge});
  if (rightEdge < area.right) pieces.push({left: rightEdge, right: area.right, top: topEdge, bottom: bottomEdge});
  return pieces;
}

// Returns the non-overlapping rectangles left uncovered by the panels and floating obstacles.
export function freeMapAreas(area) {
  const base = {left: area.left, right: area.right, top: area.top, bottom: area.bottom};
  const pieces = (area.obstacles ?? []).reduce(
    (currentAreas, obstacle) => currentAreas.flatMap(current => splitAroundObstacle(current, obstacle)),
    [base]
  );
  return pieces.filter(piece => piece.right > piece.left && piece.bottom > piece.top);
}

function isInside({x, y}, {left, right, top, bottom}) {
  return x >= left && x <= right && y >= top && y <= bottom;
}

// True when no panel covers this point of the map. Framing keeps clear of the whole header row and of the buttons at the
// right edge, but the map beside them is visible.
export function isOnUncoveredMap(point, geometry) {
  const {width, header} = geometry;
  if (header && isInside(point, header)) return false;
  const area = {...uncoveredMapArea({...geometry, headerBottom: 0}), right: width};
  return freeMapAreas(area).some(freeArea => isInside(point, freeArea));
}

function rectangleArea({left, right, top, bottom}) {
  return (right - left) * (bottom - top);
}

export function uncoveredMapOffset(geometry) {
  const area = uncoveredMapArea(geometry);
  const areas = freeMapAreas(area);
  // A card can cover the whole free map, so fall back to the unpartitioned area.
  const largest = areas.length
    ? areas.reduce((best, candidate) => (rectangleArea(candidate) > rectangleArea(best) ? candidate : best))
    : area;
  const centreX = (largest.left + largest.right) / 2 - geometry.width / 2;
  const centreY = (largest.top + largest.bottom) / 2 - geometry.height / 2;
  return [centreX, centreY];
}

// A chosen place inside this share of one uncovered rectangle needs no camera move.
export const FOCUS_ZONE_RATIO = 0.75;

function isInsideFocusRectangle({x, y}, {left, right, top, bottom}) {
  const insetX = ((right - left) * (1 - FOCUS_ZONE_RATIO)) / 2;
  const insetY = ((bottom - top) * (1 - FOCUS_ZONE_RATIO)) / 2;
  return x >= left + insetX && x <= right - insetX && y >= top + insetY && y <= bottom - insetY;
}

export function isInFocusZone(point, area) {
  return freeMapAreas(area).some(free => isInsideFocusRectangle(point, free));
}

// The card reaches the Locate column when their horizontal spans overlap, whatever their vertical positions.
export function doesCardReachLocateColumn(cardBox, locateBox) {
  if (!cardBox || !locateBox) return false;
  return cardBox.right >= locateBox.left && cardBox.left <= locateBox.right;
}
