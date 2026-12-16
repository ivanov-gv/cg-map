package pmtiles

import "fmt"

// TileID converts tile coordinates to a PMTiles tile ID:
// the count of all tiles on lower zooms plus the Hilbert curve index of (x, y) on zoom z
//
//nolint:mnd // constants of the tile count formula and the Hilbert curve
func TileID(z uint8, x, y uint32) (uint64, error) {
	// validate coordinates against the zoom grid
	if z > MaxZoom {
		return 0, fmt.Errorf("TileID [z=%d]: %w", z, ErrInvalidTileCoordinates)
	}
	tilesPerSide := uint64(1) << z
	if uint64(x) >= tilesPerSide || uint64(y) >= tilesPerSide {
		return 0, fmt.Errorf("TileID [z=%d, x=%d, y=%d]: %w", z, x, y, ErrInvalidTileCoordinates)
	}

	// tiles on zooms 0..z-1: (4^z - 1) / 3
	tilesOnLowerZooms := (tilesPerSide*tilesPerSide - 1) / 3

	// Hilbert index, rotating the quadrant at every level
	remainingX, remainingY := uint64(x), uint64(y)
	var hilbertIndex uint64
	for quadrantSide := tilesPerSide / 2; quadrantSide > 0; quadrantSide /= 2 {
		var xBit, yBit uint64
		if remainingX&quadrantSide > 0 {
			xBit = 1
		}
		if remainingY&quadrantSide > 0 {
			yBit = 1
		}
		hilbertIndex += quadrantSide * quadrantSide * ((3 * xBit) ^ yBit)
		// keep only the bits below quadrantSide, then rotate within the quadrant
		remainingX, remainingY = remainingX&(quadrantSide-1), remainingY&(quadrantSide-1)
		if yBit == 0 {
			if xBit == 1 {
				remainingX, remainingY = quadrantSide-1-remainingX, quadrantSide-1-remainingY
			}
			remainingX, remainingY = remainingY, remainingX
		}
	}
	return tilesOnLowerZooms + hilbertIndex, nil
}

// TileCoordinates converts a PMTiles tile ID back to tile coordinates.
// It is the inverse of TileID.
func TileCoordinates(tileID uint64) (z uint8, x, y uint32, err error) {
	z, hilbertIndex, err := zoomAndHilbertIndex(tileID)
	if err != nil {
		return 0, 0, 0, fmt.Errorf("zoomAndHilbertIndex [tileID=%d]: %w", tileID, err)
	}
	x, y = hilbertIndexToCoordinates(z, hilbertIndex)
	return z, x, y, nil
}

// zoomAndHilbertIndex finds the zoom level containing tileID and the Hilbert index within it.
//
//nolint:mnd // 2 bits per zoom level in the 4^z tile count
func zoomAndHilbertIndex(tileID uint64) (z uint8, hilbertIndex uint64, err error) {
	var tilesOnLowerZooms uint64
	for zoom := uint8(0); zoom <= MaxZoom; zoom++ {
		tilesOnThisZoom := uint64(1) << (2 * uint64(zoom))
		// The sum fits uint64 at MaxZoom: (4^32 - 1) / 3 < 2^64.
		tilesThroughThisZoom := tilesOnLowerZooms + tilesOnThisZoom
		if tileID < tilesThroughThisZoom {
			return zoom, tileID - tilesOnLowerZooms, nil
		}
		tilesOnLowerZooms = tilesThroughThisZoom
	}
	return 0, 0, fmt.Errorf("tile ID [tileID=%d]: %w", tileID, ErrInvalidTileCoordinates)
}

// hilbertIndexToCoordinates decodes a Hilbert curve index into tile coordinates on zoom z.
//
//nolint:mnd // Hilbert curve bit extraction: 2 bits per level, 4 quadrants
func hilbertIndexToCoordinates(z uint8, hilbertIndex uint64) (x, y uint32) {
	var coordinateX, coordinateY uint64
	for quadrantSide := uint64(1); quadrantSide < uint64(1)<<z; quadrantSide *= 2 {
		xBit := 1 & (hilbertIndex / 2)
		yBit := 1 & (hilbertIndex ^ xBit)
		coordinateX, coordinateY = rotateQuadrant(quadrantSide, coordinateX, coordinateY, xBit, yBit)
		coordinateX += quadrantSide * xBit
		coordinateY += quadrantSide * yBit
		hilbertIndex /= 4
	}
	return uint32(coordinateX), uint32(coordinateY)
}

// rotateQuadrant applies the Hilbert curve quadrant rotation, the inverse of the rotation in TileID.
func rotateQuadrant(quadrantSide, coordinateX, coordinateY, xBit, yBit uint64) (uint64, uint64) {
	if yBit != 0 {
		return coordinateX, coordinateY
	}
	if xBit == 1 {
		coordinateX = quadrantSide - 1 - coordinateX
		coordinateY = quadrantSide - 1 - coordinateY
	}
	return coordinateY, coordinateX
}
