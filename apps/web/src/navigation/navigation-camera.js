// Frames the map as a GPS navigator does: from behind and above the person, looking where they are going.
// Pure: no DOM, storage or network.
const tiltDegrees = 55;
// A faster way to travel needs to see further ahead.
const zoomByLegKind = {walk: 18, car: 16.5, bus: 16};
// The position sits low on the free map, so most of the screen shows what is ahead.
const positionHeightRatio = 0.75;
const centredHeightRatio = 0.5;

// mapArea is the part of the map no panel covers, in map pixels; the offset is measured from the map's centre.
function positionOffset({left, right, top, framingBottom}, {width, height}, heightRatio) {
  return [
    (left + right) / 2 - width / 2,
    top + (framingBottom - top) * heightRatio - height / 2
  ];
}

export function navigationCamera({isHeadingUp, heading, legKind, mapArea, mapSize}) {
  const zoom = zoomByLegKind[legKind];
  if (!isHeadingUp)
    return {bearing: 0, pitch: 0, zoom, offset: positionOffset(mapArea, mapSize, centredHeightRatio)};
  return {
    bearing: heading,
    pitch: tiltDegrees,
    zoom,
    offset: positionOffset(mapArea, mapSize, positionHeightRatio)
  };
}
