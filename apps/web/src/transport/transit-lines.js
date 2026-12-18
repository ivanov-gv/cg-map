const defaultLineColour = '#1769aa';
const compassWords = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const degreesPerCompassSector = 45;
const fullCircleDegrees = degreesPerCompassSector * compassWords.length;
const earthRadiusMetres = 6371008.8;
const radiansPerDegree = Math.PI / 180;
const webMercatorCircumferenceMetres = 40075016.686;
const webMercatorTileSizePixels = 512;
const lineNumberGapPixels = 40;
const lineNumberMinimumSeparationPixels = 36;
const maximumLineNumberSeparationMetres = 40;
const sameRoadToleranceMetres = 25;
const minimumPieceMetres = 30;
const maximumMergeSampleDistanceMetres = sameRoadToleranceMetres / 2;
const mergeBoundarySearchIterations = 10;
const directionHysteresisDegrees = 20;
const minimumRunMetres = 60;

export function metresPerPixelAtZoom(latitude, zoom) {
  return webMercatorCircumferenceMetres * Math.cos(latitude * radiansPerDegree) /
    (webMercatorTileSizePixels * 2 ** zoom);
}

export function lineNumberSpacingMetresAtZoomBand(latitude, zoomBand, lineCount) {
  return lineNumberGapPixels * lineCount * metresPerPixelAtZoom(latitude, zoomBand + 0.5);
}

export function minimumLineNumberSeparationMetresAtZoomBand(latitude, zoomBand) {
  const screenSeparationMetres = lineNumberMinimumSeparationPixels * metresPerPixelAtZoom(latitude, zoomBand + 0.5);
  return Math.min(maximumLineNumberSeparationMetres, screenSeparationMetres);
}

function distanceBetweenCoordinatesMetres(firstCoordinate, secondCoordinate) {
  const latitudeDifferenceRadians = (secondCoordinate[1] - firstCoordinate[1]) * radiansPerDegree;
  const longitudeDifferenceRadians = (secondCoordinate[0] - firstCoordinate[0]) * radiansPerDegree;
  const haversine = Math.sin(latitudeDifferenceRadians / 2) ** 2 +
    Math.cos(firstCoordinate[1] * radiansPerDegree) *
    Math.cos(secondCoordinate[1] * radiansPerDegree) *
    Math.sin(longitudeDifferenceRadians / 2) ** 2;
  const boundedHaversine = Math.min(1, haversine);
  const centralAngleRadians = 2 * Math.atan2(Math.sqrt(boundedHaversine), Math.sqrt(1 - boundedHaversine));
  return earthRadiusMetres * centralAngleRadians;
}

function routeCoordinatesAreReversed(lineCoordinates) {
  const firstRouteCoordinate = lineCoordinates[0];
  const lastRouteCoordinate = lineCoordinates.at(-1);
  return firstRouteCoordinate[0] > lastRouteCoordinate[0] ||
    (firstRouteCoordinate[0] === lastRouteCoordinate[0] && firstRouteCoordinate[1] > lastRouteCoordinate[1]);
}

// Measures a route from a direction-independent endpoint.
function measuredRoutePath(lineCoordinates) {
  if (lineCoordinates.length === 0) {
    return {coordinates: lineCoordinates, startCoordinate: undefined, segments: [], distanceMetres: 0};
  }

  const isReversed = routeCoordinatesAreReversed(lineCoordinates);
  const startCoordinate = lineCoordinates[isReversed ? lineCoordinates.length - 1 : 0];
  const segments = [];
  let distanceMetres = 0;
  for (let segmentIndex = 0; segmentIndex < lineCoordinates.length - 1; segmentIndex++) {
    const firstCoordinateIndex = isReversed ? lineCoordinates.length - 1 - segmentIndex : segmentIndex;
    const secondCoordinateIndex = firstCoordinateIndex + (isReversed ? -1 : 1);
    const firstCoordinate = lineCoordinates[firstCoordinateIndex];
    const secondCoordinate = lineCoordinates[secondCoordinateIndex];
    const segmentDistanceMetres = distanceBetweenCoordinatesMetres(firstCoordinate, secondCoordinate);
    segments.push({firstCoordinate, secondCoordinate, startDistanceMetres: distanceMetres, segmentDistanceMetres});
    distanceMetres += segmentDistanceMetres;
  }
  return {coordinates: lineCoordinates, startCoordinate, segments, distanceMetres};
}

// Returns measured paths so each zoom band can reuse the same route segments.
export function measureRoutePathsByLine(lineCoordinatesByLine) {
  return lineCoordinatesByLine.map(routeCoordinates => routeCoordinates.map(measuredRoutePath));
}

// Returns the distance along a route at the point nearest a coordinate.
function nearestDistanceAlongRouteMetres(routePath, coordinate) {
  const longitudeScaleMetres = earthRadiusMetres * radiansPerDegree * Math.cos(coordinate[1] * radiansPerDegree);
  const latitudeScaleMetres = earthRadiusMetres * radiansPerDegree;
  let nearestRouteDistanceMetres = 0;
  let nearestCoordinateDistanceMetres = Infinity;
  for (const segment of routePath.segments) {
    const firstXMetres = (segment.firstCoordinate[0] - coordinate[0]) * longitudeScaleMetres;
    const firstYMetres = (segment.firstCoordinate[1] - coordinate[1]) * latitudeScaleMetres;
    const segmentXMetres = (segment.secondCoordinate[0] - segment.firstCoordinate[0]) * longitudeScaleMetres;
    const segmentYMetres = (segment.secondCoordinate[1] - segment.firstCoordinate[1]) * latitudeScaleMetres;
    const segmentFraction = closestSegmentFraction(firstXMetres, firstYMetres, segmentXMetres, segmentYMetres);
    const closestXMetres = firstXMetres + segmentFraction * segmentXMetres;
    const closestYMetres = firstYMetres + segmentFraction * segmentYMetres;
    const coordinateDistanceMetres = Math.hypot(closestXMetres, closestYMetres);
    if (coordinateDistanceMetres >= nearestCoordinateDistanceMetres) continue;

    nearestCoordinateDistanceMetres = coordinateDistanceMetres;
    nearestRouteDistanceMetres = segment.startDistanceMetres + segment.segmentDistanceMetres * segmentFraction;
  }
  return nearestRouteDistanceMetres;
}

// Returns a coordinate at a measured distance from the route's canonical start.
function coordinateAtRouteDistance(routePath, distanceMetres) {
  if (routePath.segments.length === 0) {
    return routePath.startCoordinate ? [...routePath.startCoordinate] : undefined;
  }

  let lowerSegmentIndex = 0;
  let upperSegmentIndex = routePath.segments.length - 1;
  while (lowerSegmentIndex < upperSegmentIndex) {
    const middleSegmentIndex = Math.floor((lowerSegmentIndex + upperSegmentIndex) / 2);
    const middleSegment = routePath.segments[middleSegmentIndex];
    const middleSegmentEndMetres = middleSegment.startDistanceMetres + middleSegment.segmentDistanceMetres;
    if (distanceMetres <= middleSegmentEndMetres) {
      upperSegmentIndex = middleSegmentIndex;
    } else {
      lowerSegmentIndex = middleSegmentIndex + 1;
    }
  }

  const segment = routePath.segments[lowerSegmentIndex];
  const segmentFraction = segment.segmentDistanceMetres === 0
    ? 0
    : (distanceMetres - segment.startDistanceMetres) / segment.segmentDistanceMetres;
  return coordinateAtFraction(
    segment.firstCoordinate,
    segment.secondCoordinate,
    segment.segmentDistanceMetres,
    segmentFraction
  );
}

function coordinateAtFraction(firstCoordinate, secondCoordinate, segmentDistanceMetres, fraction) {
  if (fraction === 0) return [...firstCoordinate];
  if (fraction === 1) return [...secondCoordinate];
  if (segmentDistanceMetres === 0) return [...firstCoordinate];

  const angularDistanceRadians = segmentDistanceMetres / earthRadiusMetres;
  const firstLatitudeRadians = firstCoordinate[1] * radiansPerDegree;
  const firstLongitudeRadians = firstCoordinate[0] * radiansPerDegree;
  const secondLatitudeRadians = secondCoordinate[1] * radiansPerDegree;
  const secondLongitudeRadians = secondCoordinate[0] * radiansPerDegree;
  const startWeight = Math.sin((1 - fraction) * angularDistanceRadians) / Math.sin(angularDistanceRadians);
  const endWeight = Math.sin(fraction * angularDistanceRadians) / Math.sin(angularDistanceRadians);
  const x = startWeight * Math.cos(firstLatitudeRadians) * Math.cos(firstLongitudeRadians) +
    endWeight * Math.cos(secondLatitudeRadians) * Math.cos(secondLongitudeRadians);
  const y = startWeight * Math.cos(firstLatitudeRadians) * Math.sin(firstLongitudeRadians) +
    endWeight * Math.cos(secondLatitudeRadians) * Math.sin(secondLongitudeRadians);
  const z = startWeight * Math.sin(firstLatitudeRadians) + endWeight * Math.sin(secondLatitudeRadians);
  const longitude = Math.atan2(y, x) / radiansPerDegree;
  const latitude = Math.atan2(z, Math.hypot(x, y)) / radiansPerDegree;
  return [longitude, latitude];
}

// Returns the nearest point's fraction along a segment.
function closestSegmentFraction(firstXMetres, firstYMetres, segmentXMetres, segmentYMetres) {
  const segmentLengthSquaredMetres = segmentXMetres ** 2 + segmentYMetres ** 2;
  if (segmentLengthSquaredMetres === 0) return 0;

  return Math.max(0, Math.min(1,
    -(firstXMetres * segmentXMetres + firstYMetres * segmentYMetres) / segmentLengthSquaredMetres
  ));
}

function pointToSegmentDistanceMetres(point, firstCoordinate, secondCoordinate) {
  const longitudeScaleMetres = earthRadiusMetres * radiansPerDegree * Math.cos(point[1] * radiansPerDegree);
  const latitudeScaleMetres = earthRadiusMetres * radiansPerDegree;
  const firstXMetres = (firstCoordinate[0] - point[0]) * longitudeScaleMetres;
  const firstYMetres = (firstCoordinate[1] - point[1]) * latitudeScaleMetres;
  const segmentXMetres = (secondCoordinate[0] - firstCoordinate[0]) * longitudeScaleMetres;
  const segmentYMetres = (secondCoordinate[1] - firstCoordinate[1]) * latitudeScaleMetres;
  const closestFraction = closestSegmentFraction(firstXMetres, firstYMetres, segmentXMetres, segmentYMetres);
  const closestXMetres = firstXMetres + closestFraction * segmentXMetres;
  const closestYMetres = firstYMetres + closestFraction * segmentYMetres;
  return Math.hypot(closestXMetres, closestYMetres);
}

function distanceFromPathsMetres(point, paths) {
  let nearestDistanceMetres = Infinity;
  for (const path of paths) {
    if (path.length === 1) {
      nearestDistanceMetres = Math.min(nearestDistanceMetres, distanceBetweenCoordinatesMetres(point, path[0]));
      continue;
    }
    for (let coordinateIndex = 0; coordinateIndex < path.length - 1; coordinateIndex++) {
      const segmentDistanceMetres = pointToSegmentDistanceMetres(
        point,
        path[coordinateIndex],
        path[coordinateIndex + 1]
      );
      nearestDistanceMetres = Math.min(nearestDistanceMetres, segmentDistanceMetres);
      if (nearestDistanceMetres === 0) return 0;
    }
  }
  return nearestDistanceMetres;
}

function coordinateAtMergeBoundary(firstCoordinate, secondCoordinate, firstIsOutsideRoad, drawnPaths) {
  const segmentDistanceMetres = distanceBetweenCoordinatesMetres(firstCoordinate, secondCoordinate);
  let lowerFraction = 0;
  let upperFraction = 1;
  for (let searchIteration = 0; searchIteration < mergeBoundarySearchIterations; searchIteration++) {
    const middleFraction = (lowerFraction + upperFraction) / 2;
    const middleCoordinate = coordinateAtFraction(
      firstCoordinate,
      secondCoordinate,
      segmentDistanceMetres,
      middleFraction
    );
    const middleIsOutsideRoad = distanceFromPathsMetres(middleCoordinate, drawnPaths) > sameRoadToleranceMetres;
    if (middleIsOutsideRoad === firstIsOutsideRoad) {
      lowerFraction = middleFraction;
    } else {
      upperFraction = middleFraction;
    }
  }
  return coordinateAtFraction(
    firstCoordinate,
    secondCoordinate,
    segmentDistanceMetres,
    (lowerFraction + upperFraction) / 2
  );
}

function appendDifferentCoordinate(path, coordinate) {
  const previousCoordinate = path.at(-1);
  if (previousCoordinate && previousCoordinate[0] === coordinate[0] && previousCoordinate[1] === coordinate[1]) return;
  path.push(coordinate);
}

function addPieceIfLongEnough(pieces, coordinates) {
  let pieceLengthMetres = 0;
  for (let coordinateIndex = 0; coordinateIndex < coordinates.length - 1; coordinateIndex++) {
    pieceLengthMetres += distanceBetweenCoordinatesMetres(coordinates[coordinateIndex], coordinates[coordinateIndex + 1]);
  }
  if (pieceLengthMetres >= minimumPieceMetres) pieces.push(coordinates);
}

function variantPiecesOutsideRoad(variantPath, drawnPaths) {
  if (variantPath.length < 2) return [];

  const pieces = [];
  let pieceCoordinates = [];
  let previousCoordinate = variantPath[0];
  let previousIsOutsideRoad = distanceFromPathsMetres(previousCoordinate, drawnPaths) > sameRoadToleranceMetres;
  if (previousIsOutsideRoad) pieceCoordinates.push(previousCoordinate);

  for (let segmentIndex = 0; segmentIndex < variantPath.length - 1; segmentIndex++) {
    const firstCoordinate = variantPath[segmentIndex];
    const secondCoordinate = variantPath[segmentIndex + 1];
    const segmentDistanceMetres = distanceBetweenCoordinatesMetres(firstCoordinate, secondCoordinate);
    const sampleCount = Math.max(1, Math.ceil(segmentDistanceMetres / maximumMergeSampleDistanceMetres));
    for (let sampleIndex = 1; sampleIndex <= sampleCount; sampleIndex++) {
      const fraction = sampleIndex / sampleCount;
      const sampleCoordinate = coordinateAtFraction(firstCoordinate, secondCoordinate, segmentDistanceMetres, fraction);
      const sampleIsOutsideRoad = distanceFromPathsMetres(sampleCoordinate, drawnPaths) > sameRoadToleranceMetres;
      const hasRoadTransition = previousIsOutsideRoad !== sampleIsOutsideRoad;
      if (hasRoadTransition) {
        const boundaryCoordinate = coordinateAtMergeBoundary(
          previousCoordinate,
          sampleCoordinate,
          previousIsOutsideRoad,
          drawnPaths
        );
        appendDifferentCoordinate(pieceCoordinates, boundaryCoordinate);
      }
      if (hasRoadTransition && !sampleIsOutsideRoad) {
        addPieceIfLongEnough(pieces, pieceCoordinates);
        pieceCoordinates = [];
      }
      if (sampleIsOutsideRoad && sampleIndex === sampleCount) {
        appendDifferentCoordinate(pieceCoordinates, sampleCoordinate);
      }
      previousCoordinate = sampleCoordinate;
      previousIsOutsideRoad = sampleIsOutsideRoad;
    }
  }

  if (pieceCoordinates.length > 0) addPieceIfLongEnough(pieces, pieceCoordinates);
  return pieces;
}

// Returns the first route path and only later pieces that take a different road.
export function mergeVariantPaths(variantPaths) {
  if (variantPaths.length === 0) return [];

  const mergedPaths = [variantPaths[0]];
  for (let variantIndex = 1; variantIndex < variantPaths.length; variantIndex++) {
    const uniquePieces = variantPiecesOutsideRoad(variantPaths[variantIndex], mergedPaths);
    mergedPaths.push(...uniquePieces);
  }
  return mergedPaths;
}

// Returns route coordinates spaced by distance, with short routes labelled at their midpoint.
export function lineNumberAnchors(lineCoordinates, spacingMetres, phaseMetres) {
  if (lineCoordinates.length === 0) return [];
  if (lineCoordinates.length === 1) return [[...lineCoordinates[0]]];

  const isReversed = routeCoordinatesAreReversed(lineCoordinates);
  const segmentDistancesMetres = [];
  let lineDistanceMetres = 0;
  for (let segmentIndex = 0; segmentIndex < lineCoordinates.length - 1; segmentIndex++) {
    const firstCoordinateIndex = isReversed ? lineCoordinates.length - 1 - segmentIndex : segmentIndex;
    const secondCoordinateIndex = firstCoordinateIndex + (isReversed ? -1 : 1);
    const firstCoordinate = lineCoordinates[firstCoordinateIndex];
    const secondCoordinate = lineCoordinates[secondCoordinateIndex];
    const segmentDistanceMetres = distanceBetweenCoordinatesMetres(firstCoordinate, secondCoordinate);
    segmentDistancesMetres.push(segmentDistanceMetres);
    lineDistanceMetres += segmentDistanceMetres;
  }

  const isShortRoute = lineDistanceMetres < spacingMetres;
  let nextAnchorDistanceMetres = isShortRoute ? lineDistanceMetres / 2 : phaseMetres;
  const anchors = [];
  let segmentStartDistanceMetres = 0;
  for (let segmentIndex = 0; segmentIndex < segmentDistancesMetres.length; segmentIndex++) {
    const firstCoordinateIndex = isReversed ? lineCoordinates.length - 1 - segmentIndex : segmentIndex;
    const secondCoordinateIndex = firstCoordinateIndex + (isReversed ? -1 : 1);
    const segmentDistanceMetres = segmentDistancesMetres[segmentIndex];
    const segmentEndDistanceMetres = segmentStartDistanceMetres + segmentDistanceMetres;
    while (nextAnchorDistanceMetres <= segmentEndDistanceMetres && nextAnchorDistanceMetres <= lineDistanceMetres) {
      const segmentFraction = segmentDistanceMetres === 0
        ? 0
        : (nextAnchorDistanceMetres - segmentStartDistanceMetres) / segmentDistanceMetres;
      anchors.push(coordinateAtFraction(
        lineCoordinates[firstCoordinateIndex],
        lineCoordinates[secondCoordinateIndex],
        segmentDistanceMetres,
        segmentFraction
      ));
      nextAnchorDistanceMetres = isShortRoute ? Infinity : nextAnchorDistanceMetres + spacingMetres;
    }
    segmentStartDistanceMetres = segmentEndDistanceMetres;
  }
  return anchors;
}

export function uprightTextRotationDegrees(textRotationDegrees) {
  const normalizedRotationDegrees = ((textRotationDegrees % 360) + 360) % 360;
  if (normalizedRotationDegrees > 90 && normalizedRotationDegrees < 270) {
    return normalizedRotationDegrees - 180;
  }
  return normalizedRotationDegrees > 180 ? normalizedRotationDegrees - 360 : normalizedRotationDegrees;
}

function lineSegmentTextRotationDegrees(firstCoordinate, secondCoordinate) {
  const meanLatitudeRadians = (firstCoordinate[1] + secondCoordinate[1]) / 2 * radiansPerDegree;
  const eastwardDistanceMetres = (secondCoordinate[0] - firstCoordinate[0]) *
    earthRadiusMetres * radiansPerDegree * Math.cos(meanLatitudeRadians);
  const northwardDistanceMetres = (secondCoordinate[1] - firstCoordinate[1]) * earthRadiusMetres * radiansPerDegree;
  const screenRotationDegrees = Math.atan2(-northwardDistanceMetres, eastwardDistanceMetres) / radiansPerDegree;
  return uprightTextRotationDegrees(screenRotationDegrees);
}

function lineTextRotationAtCoordinate(lineCoordinates, anchorCoordinates) {
  let nearestSegmentDistanceMetres = Infinity;
  let textRotationDegrees = 0;
  for (let coordinateIndex = 0; coordinateIndex < lineCoordinates.length - 1; coordinateIndex++) {
    const firstCoordinate = lineCoordinates[coordinateIndex];
    const secondCoordinate = lineCoordinates[coordinateIndex + 1];
    const segmentDistanceMetres = pointToSegmentDistanceMetres(anchorCoordinates, firstCoordinate, secondCoordinate);
    if (segmentDistanceMetres >= nearestSegmentDistanceMetres) continue;
    nearestSegmentDistanceMetres = segmentDistanceMetres;
    textRotationDegrees = lineSegmentTextRotationDegrees(firstCoordinate, secondCoordinate);
  }
  return textRotationDegrees;
}

// Returns an upright label anchor at a distance along its route.
function lineNumberAnchorAtRouteDistance(routePath, distanceMetres, lineIndex, ringIndex) {
  const coordinates = coordinateAtRouteDistance(routePath, distanceMetres);
  return {
    lineIndex,
    ringIndex,
    coordinates,
    textRotationDegrees: lineTextRotationAtCoordinate(routePath.coordinates, coordinates)
  };
}

// Returns ring-phased anchors along one route path, on both sides of the preferred point when provided.
function lineNumberAnchorsForRoutePath(routePath, lineIndex, lineCount, spacingMetres, preferredAnchorCoordinate) {
  if (!routePath.startCoordinate) return [];

  const hasPreferredAnchor = preferredAnchorCoordinate !== undefined;
  const anchorDistanceMetres = hasPreferredAnchor
    ? nearestDistanceAlongRouteMetres(routePath, preferredAnchorCoordinate)
    : 0;
  if (!hasPreferredAnchor && routePath.distanceMetres < spacingMetres) {
    return [lineNumberAnchorAtRouteDistance(routePath, routePath.distanceMetres / 2, lineIndex, 0)];
  }

  const lineOffsetMetres = lineIndex * spacingMetres / lineCount;
  const maximumDistanceFromAnchorMetres = hasPreferredAnchor
    ? Math.max(anchorDistanceMetres, routePath.distanceMetres - anchorDistanceMetres)
    : routePath.distanceMetres;
  const anchors = [];
  for (let ringIndex = 0; ; ringIndex++) {
    const distanceFromAnchorMetres = ringIndex * spacingMetres + lineOffsetMetres;
    if (distanceFromAnchorMetres > maximumDistanceFromAnchorMetres) break;

    const forwardDistanceMetres = anchorDistanceMetres + distanceFromAnchorMetres;
    if (forwardDistanceMetres <= routePath.distanceMetres) {
      anchors.push(lineNumberAnchorAtRouteDistance(
        routePath,
        forwardDistanceMetres,
        lineIndex,
        ringIndex
      ));
    }

    const backwardDistanceMetres = anchorDistanceMetres - distanceFromAnchorMetres;
    if (hasPreferredAnchor && distanceFromAnchorMetres > 0 && backwardDistanceMetres >= 0) {
      anchors.push(lineNumberAnchorAtRouteDistance(
        routePath,
        backwardDistanceMetres,
        lineIndex,
        ringIndex
      ));
    }
  }
  return anchors;
}

// Returns ring-ordered anchors from measured paths, dropping nearby candidates only in favour of lower-index lines.
export function lineNumberAnchorsForLines(
  measuredRoutePathsByLine,
  spacingMetres,
  minimumLineNumberSeparationMetres,
  preferredAnchorCoordinate
) {
  const lineCount = measuredRoutePathsByLine.length;
  if (lineCount === 0) return [];

  const anchorCandidates = [];
  for (const [lineIndex, routePaths] of measuredRoutePathsByLine.entries()) {
    for (const routePath of routePaths) {
      anchorCandidates.push(...lineNumberAnchorsForRoutePath(
        routePath,
        lineIndex,
        lineCount,
        spacingMetres,
        preferredAnchorCoordinate
      ));
    }
  }

  anchorCandidates.sort((firstAnchor, secondAnchor) => {
    const firstPriority = firstAnchor.ringIndex * lineCount + firstAnchor.lineIndex;
    const secondPriority = secondAnchor.ringIndex * lineCount + secondAnchor.lineIndex;
    return firstPriority - secondPriority;
  });

  const selectedAnchors = [];
  for (const anchor of anchorCandidates) {
    const isTooCloseToEarlierLine = selectedAnchors.some(selectedAnchor =>
      selectedAnchor.lineIndex < anchor.lineIndex &&
      distanceBetweenCoordinatesMetres(selectedAnchor.coordinates, anchor.coordinates) <
        minimumLineNumberSeparationMetres
    );
    if (!isTooCloseToEarlierLine) selectedAnchors.push(anchor);
  }
  return selectedAnchors;
}

function segmentBearingDegrees(firstCoordinate, secondCoordinate) {
  if (firstCoordinate[0] === secondCoordinate[0] && firstCoordinate[1] === secondCoordinate[1]) return undefined;

  const firstLatitudeRadians = firstCoordinate[1] * radiansPerDegree;
  const secondLatitudeRadians = secondCoordinate[1] * radiansPerDegree;
  const longitudeDifferenceRadians = (secondCoordinate[0] - firstCoordinate[0]) * radiansPerDegree;
  const eastwardComponent = Math.sin(longitudeDifferenceRadians) * Math.cos(secondLatitudeRadians);
  const northwardComponent = Math.cos(firstLatitudeRadians) * Math.sin(secondLatitudeRadians) -
    Math.sin(firstLatitudeRadians) * Math.cos(secondLatitudeRadians) * Math.cos(longitudeDifferenceRadians);
  return (Math.atan2(eastwardComponent, northwardComponent) / radiansPerDegree + 360) % 360;
}

function directionChangesAfterHysteresis(bearingDegrees, isEastward) {
  if (isEastward) {
    return bearingDegrees > 180 + directionHysteresisDegrees &&
      bearingDegrees < 360 - directionHysteresisDegrees;
  }
  return bearingDegrees > directionHysteresisDegrees &&
    bearingDegrees < 180 - directionHysteresisDegrees;
}

// Consolidates short directional runs into adjacent runs without dropping route coordinates.
function mergeShortDirectionRuns(directionRuns) {
  const mergedDirectionRuns = [];
  let runIndex = 0;
  while (runIndex < directionRuns.length) {
    const directionRun = directionRuns[runIndex];
    if (directionRun.distanceMetres >= minimumRunMetres) {
      mergedDirectionRuns.push(directionRun);
      runIndex++;
      continue;
    }

    const firstShortRunIndex = runIndex;
    const shortRunCoordinates = [];
    let shortRunDistanceMetres = 0;
    while (runIndex < directionRuns.length && directionRuns[runIndex].distanceMetres < minimumRunMetres) {
      const shortRun = directionRuns[runIndex];
      const firstCoordinateIndex = shortRunCoordinates.length === 0 ? 0 : 1;
      for (let coordinateIndex = firstCoordinateIndex; coordinateIndex < shortRun.coordinates.length; coordinateIndex++) {
        shortRunCoordinates.push(shortRun.coordinates[coordinateIndex]);
      }
      shortRunDistanceMetres += shortRun.distanceMetres;
      runIndex++;
    }

    const previousRun = mergedDirectionRuns.at(-1);
    const nextRun = directionRuns[runIndex];
    if (!previousRun && !nextRun) {
      mergedDirectionRuns.push({
        coordinates: shortRunCoordinates,
        isEastward: directionRuns[firstShortRunIndex].isEastward,
        distanceMetres: shortRunDistanceMetres
      });
      continue;
    }

    if (!previousRun || (nextRun && previousRun.distanceMetres < nextRun.distanceMetres)) {
      const mergedCoordinates = [];
      for (let coordinateIndex = 0; coordinateIndex < shortRunCoordinates.length - 1; coordinateIndex++) {
        mergedCoordinates.push(shortRunCoordinates[coordinateIndex]);
      }
      for (const coordinate of nextRun.coordinates) mergedCoordinates.push(coordinate);
      nextRun.coordinates = mergedCoordinates;
      nextRun.distanceMetres += shortRunDistanceMetres;
      continue;
    }

    for (let coordinateIndex = 1; coordinateIndex < shortRunCoordinates.length; coordinateIndex++) {
      previousRun.coordinates.push(shortRunCoordinates[coordinateIndex]);
    }
    previousRun.distanceMetres += shortRunDistanceMetres;
  }
  return mergedDirectionRuns;
}

// Returns eastward-oriented runs, merging directional changes shorter than 60 metres.
export function eastwardLineRuns(lineCoordinates) {
  if (lineCoordinates.length === 0) return [];
  if (lineCoordinates.length === 1) return [[...lineCoordinates]];

  const directionRuns = [];
  let runCoordinates = [lineCoordinates[0]];
  let runIsEastward;
  let runDistanceMetres = 0;
  for (let coordinateIndex = 0; coordinateIndex < lineCoordinates.length - 1; coordinateIndex++) {
    const firstCoordinate = lineCoordinates[coordinateIndex];
    const secondCoordinate = lineCoordinates[coordinateIndex + 1];
    const bearingDegrees = segmentBearingDegrees(firstCoordinate, secondCoordinate);
    const hasDirectionChanged = bearingDegrees !== undefined && runIsEastward !== undefined &&
      directionChangesAfterHysteresis(bearingDegrees, runIsEastward);
    if (hasDirectionChanged) {
      directionRuns.push({coordinates: runCoordinates, isEastward: runIsEastward, distanceMetres: runDistanceMetres});
      runCoordinates = [firstCoordinate];
      runIsEastward = !runIsEastward;
      runDistanceMetres = 0;
    } else if (runIsEastward === undefined && bearingDegrees !== undefined) {
      runIsEastward = bearingDegrees <= 180;
    }
    runDistanceMetres += distanceBetweenCoordinatesMetres(firstCoordinate, secondCoordinate);
    runCoordinates.push(secondCoordinate);
  }

  directionRuns.push({
    coordinates: runCoordinates,
    isEastward: runIsEastward ?? true,
    distanceMetres: runDistanceMetres
  });
  const mergedDirectionRuns = mergeShortDirectionRuns(directionRuns);
  return mergedDirectionRuns.map(({coordinates, isEastward}) => isEastward ? coordinates : coordinates.reverse());
}

// Returns Podgorica lines keyed by their exact published number.
export function podgoricaLineByNumber(routes) {
  const linesByNumber = new Map();
  for (const line of routes.lines) {
    const hasPodgoricaMembership = (line.sourceMemberships ?? [])
      .some(sourceMembership => sourceMembership.sourceEntityId.startsWith('epodgorica:'));
    if (!hasPodgoricaMembership) continue;
    linesByNumber.set(line.number, line);
  }
  return linesByNumber;
}

// Returns Podgorica lines whose route variants include the selected stop, sorted by route number.
export function linesAtStop(routes, stopEntityId) {
  const podgoricaLinesByNumber = podgoricaLineByNumber(routes);
  const podgoricaLines = [...podgoricaLinesByNumber.values()];
  const linesByEntityId = new Map(podgoricaLines.map(line => [line.entityId, line]));
  const linesByDirectionEntityId = new Map();
  for (const direction of routes.directions) {
    const line = linesByEntityId.get(direction.lineEntityId);
    if (line) linesByDirectionEntityId.set(direction.entityId, line);
  }

  const linesAtSelectedStop = new Map();
  for (const variant of routes.variants) {
    if (!variant.stops.includes(stopEntityId)) continue;
    const line = linesByDirectionEntityId.get(variant.directionEntityId);
    if (line) linesAtSelectedStop.set(line.number, line);
  }

  return [...linesAtSelectedStop.values()].sort((firstLine, secondLine) =>
    firstLine.number.localeCompare(secondLine.number, 'en', {numeric: true})
  );
}

// Returns route geometry and the directions for one canonical line.
export function lineRoute(line, routes, stopsByEntityId) {
  const colour = line.colour ?? defaultLineColour;
  const lineDirections = routes.directions.filter(direction => direction.lineEntityId === line.entityId);
  const stopIdsByDirection = new Map(lineDirections.map(direction => [direction.entityId, new Set()]));
  const stopIds = new Set();
  const features = [];
  let hasStreetPathForEveryVariant = true;

  for (const variant of routes.variants) {
    const directionStopIds = stopIdsByDirection.get(variant.directionEntityId);
    if (!directionStopIds) continue;

    const hasStreetPath = variant.path !== undefined;
    if (!hasStreetPath) hasStreetPathForEveryVariant = false;
    const coordinates = hasStreetPath ? variant.path : [];
    for (const variantStop of variant.stops) {
      const isTurn = typeof variantStop !== 'string';
      if (isTurn && !hasStreetPath) coordinates.push(variantStop.turn);
      if (isTurn) continue;

      stopIds.add(variantStop);
      directionStopIds.add(variantStop);
      if (hasStreetPath) continue;
      const stop = stopsByEntityId.get(variantStop);
      if (!stop) continue;
      coordinates.push(stop.geometry.coordinates);
    }

    features.push({
      type: 'Feature',
      properties: {lineEntityId: line.entityId, colour},
      geometry: {type: 'LineString', coordinates}
    });
  }

  // Count each stop once per direction, even when several variants include it.
  const directions = lineDirections.map(direction => ({
    headsign: direction.headsign,
    stopCount: stopIdsByDirection.get(direction.entityId).size
  }));

  return {
    colour,
    directions,
    features,
    hasStreetPathForEveryVariant: features.length > 0 && hasStreetPathForEveryVariant,
    stopIds
  };
}

// Returns the eight-way compass direction, or undefined for an unknown bearing.
export function compassWord(bearingDegrees) {
  if (!Number.isFinite(bearingDegrees)) return undefined;

  const normalizedBearingDegrees = ((bearingDegrees % fullCircleDegrees) + fullCircleDegrees) % fullCircleDegrees;
  const sectorIndex = Math.floor((normalizedBearingDegrees + degreesPerCompassSector / 2) / degreesPerCompassSector);
  return compassWords[sectorIndex % compassWords.length];
}

// Returns card text and direction data for one live line selection.
function lineName(line) {
  const name = line?.name ?? line?.number ?? '';
  const namePrefix = `L${line.number} `;
  return name.startsWith(namePrefix) ? name.slice(namePrefix.length) : name;
}

function routeSource(hasStreetPathForEveryVariant, sourceDate) {
  const routeDescription = hasStreetPathForEveryVariant
    ? 'path along the streets: OpenStreetMap routing.'
    : 'drawn stop to stop.';
  return `Route: ePodgorica snapshot ${sourceDate}, ${routeDescription}`;
}

// Returns a line summary and direction data, with a bus heading only for a live vehicle selection.
export function busCard({liveLine, line, route, busCount, bearing, sourceDate}) {
  const lineNumber = liveLine ?? line?.number;
  const busNoun = busCount === 1 ? 'bus' : 'buses';
  const lineSummary = liveLine === undefined
    ? `${busCount} ${busNoun} on the map`
    : `${busCount} ${busNoun} of this line on the map`;
  const card = {
    eyebrow: liveLine === undefined ? `Line ${lineNumber}` : `Bus · line ${lineNumber}`,
    title: line ? lineName(line) : lineNumber,
    summary: lineSummary,
    directions: route?.directions ?? [],
    source: `Live positions: ePodgorica. ${routeSource(route?.hasStreetPathForEveryVariant, sourceDate)}`,
    routeKnown: Boolean(line)
  };

  const vehicleHeading = compassWord(bearing);
  if (vehicleHeading !== undefined) card.vehicleHeading = vehicleHeading;
  return card;
}

// Returns the stop card rows and line-chip data without implying arrival times.
export function stopCard({stop, lines, sourceDate}) {
  const lineCards = lines.map(({line, route, busCount}) => {
    const busNoun = busCount === 1 ? 'bus' : 'buses';
    return {
      number: line.number,
      colour: route.colour,
      heading: lineName(line),
      busCountText: `${busCount} ${busNoun} on the map`
    };
  });
  const hasStreetPathForEveryVariant = lines.length > 0 && lines.every(({route}) =>
    route?.hasStreetPathForEveryVariant
  );
  const routeSourceText = hasStreetPathForEveryVariant
    ? `${routeSource(hasStreetPathForEveryVariant, sourceDate)} `
    : '';
  const card = {
    eyebrow: 'Bus stop',
    title: stop.properties.name ?? stop.properties.entityId,
    source: `Stop: ePodgorica snapshot ${sourceDate}. Live positions: ePodgorica. ${routeSourceText}No timetable or arrival times.`,
    chips: lineCards.map(({number, colour}) => ({number, colour})),
    sections: lineCards.map(({number, heading, busCountText}) => ({
      id: `line-${number}`,
      lineNumber: number,
      heading,
      rows: [{label: '', value: busCountText}]
    }))
  };
  if (lineCards.length === 0) card.subtitle = 'No lines in the route data stop here.';
  return card;
}