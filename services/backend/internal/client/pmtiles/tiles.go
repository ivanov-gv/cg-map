package pmtiles

import (
	"fmt"
	"iter"
)

// Tile is one map tile stored in an archive.
// Data holds the bytes exactly as stored (see Header().TileCompression).
type Tile struct {
	Z    uint8
	X, Y uint32
	Data []byte
}

// Tiles returns an iterator over all tiles in the archive in tile ID order.
// Each run of identical tile content is expanded into one Tile per tile ID.
// Iteration stops at the first error.
func (a *Archive) Tiles() iter.Seq2[Tile, error] {
	return func(yield func(Tile, error) bool) {
		a.walkDirectory(a.rootDirectory, 0, yield)
	}
}

// walkDirectory yields every tile in directory and its leaf descendants in tile ID order.
func (a *Archive) walkDirectory(directory []entry, depth int, yield func(Tile, error) bool) bool {
	for _, directoryEntry := range directory {
		if directoryEntry.RunLength == 0 {
			if !a.walkLeafEntry(directoryEntry, depth, yield) {
				return false
			}
			continue
		}
		if !a.yieldTileRun(directoryEntry, yield) {
			return false
		}
	}
	return true
}

// walkLeafEntry descends into a leaf directory entry and yields its tiles.
func (a *Archive) walkLeafEntry(leaf entry, depth int, yield func(Tile, error) bool) bool {
	// Tile() allows at most maxDirectoryDepth-1 leaf descents (root + 3 leaf levels).
	if depth >= maxDirectoryDepth-1 {
		yield(Tile{}, fmt.Errorf("tile directory depth [depth=%d]: %w", depth, ErrMaxDirectoryDepth))
		return false
	}
	leafEntries, err := a.leafDirectory(leaf)
	if err != nil {
		yield(Tile{}, fmt.Errorf("a.leafDirectory [offset=%d]: %w", leaf.Offset, err))
		return false
	}
	return a.walkDirectory(leafEntries, depth+1, yield)
}

// yieldTileRun reads one tile entry and yields a Tile for every tile ID in its run.
func (a *Archive) yieldTileRun(tileEntry entry, yield func(Tile, error) bool) bool {
	tileBytes, err := a.readTile(tileEntry)
	if err != nil {
		yield(Tile{}, fmt.Errorf("a.readTile [tileID=%d]: %w", tileEntry.TileID, err))
		return false
	}
	for runOffset := uint64(0); runOffset < tileEntry.RunLength; runOffset++ {
		tileID := tileEntry.TileID + runOffset
		z, x, y, err := TileCoordinates(tileID)
		if err != nil {
			yield(Tile{}, fmt.Errorf("TileCoordinates [tileID=%d]: %w", tileID, err))
			return false
		}
		if !yield(Tile{Z: z, X: x, Y: y, Data: tileBytes}, nil) {
			return false
		}
	}
	return true
}
