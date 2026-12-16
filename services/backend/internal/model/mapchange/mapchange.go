// Package mapchange contains transport-neutral data for tile changes.
package mapchange

import "crypto/sha256"

// Changes lists tile coordinates that differ between two archive releases.
type Changes struct {
	From    string
	To      string
	Changed []string
	Removed []string
}

// TileIDToHash associates tile IDs with hashes of their decompressed content.
type TileIDToHash map[uint64][sha256.Size]byte

// TileHashes stores decompressed-content hashes by tile ID and in tile ID order.
type TileHashes struct {
	ByID       TileIDToHash
	IDsInOrder []uint64
}
