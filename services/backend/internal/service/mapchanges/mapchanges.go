// Package mapchanges compares PMTiles archives and reports which tiles changed between releases.
package mapchanges

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"strconv"

	"github.com/ivanov-gv/cg-map/services/backend/internal/client/pmtiles"
)

const formatVersion = 1

// Changes lists tile coordinates that differ between two archive releases.
type Changes struct {
	From    string
	To      string
	Changed []string
	Removed []string
}

type changesDocument struct {
	Version int      `json:"version"`
	From    string   `json:"from"`
	To      string   `json:"to"`
	Changed []string `json:"changed"`
	Removed []string `json:"removed"`
}

// MarshalJSON writes the stable JSON format: both lists are always arrays.
func (c Changes) MarshalJSON() ([]byte, error) {
	document := changesDocument{
		Version: formatVersion,
		From:    c.From,
		To:      c.To,
		Changed: c.Changed,
		Removed: c.Removed,
	}
	if document.Changed == nil {
		document.Changed = []string{}
	}
	if document.Removed == nil {
		document.Removed = []string{}
	}
	return json.Marshal(document)
}

// TileHashes are decompressed-content hashes keyed by tile ID, with tile IDs in tile ID order.
type TileHashes struct {
	ByID       map[uint64][sha256.Size]byte
	IDsInOrder []uint64
}

// CollectTileHashes reads all tiles from an archive and returns their decompressed-content hashes.
func CollectTileHashes(archive *pmtiles.Archive) (TileHashes, error) {
	tileCompression := archive.Header().TileCompression
	if !isSupportedTileCompression(tileCompression) {
		return TileHashes{}, fmt.Errorf("unsupported tile compression: %s", tileCompression)
	}
	hashesByTileID := make(map[uint64][sha256.Size]byte)
	tileIDsInOrder := make([]uint64, 0)
	for tile, err := range archive.Tiles() {
		if err != nil {
			return TileHashes{}, fmt.Errorf("iterate tiles: %w", err)
		}
		tileID, err := pmtiles.TileID(tile.Z, tile.X, tile.Y)
		if err != nil {
			return TileHashes{}, fmt.Errorf("tile id [z=%d, x=%d, y=%d]: %w", tile.Z, tile.X, tile.Y, err)
		}
		contentHash, err := hashTileContent(tile.Data, tileCompression)
		if err != nil {
			return TileHashes{}, fmt.Errorf("hash tile [z=%d, x=%d, y=%d]: %w", tile.Z, tile.X, tile.Y, err)
		}
		hashesByTileID[tileID] = contentHash
		tileIDsInOrder = append(tileIDsInOrder, tileID)
	}
	return TileHashes{ByID: hashesByTileID, IDsInOrder: tileIDsInOrder}, nil
}

// Compare returns the tile coordinates that differ between two hashed archives.
// Changed contains tiles whose content differs or that are new in newest.
// Removed contains tiles only in older. Both lists are in tile ID order.
func Compare(older, newest TileHashes) (Changes, error) {
	changed, err := collectChangedTiles(older.ByID, newest)
	if err != nil {
		return Changes{}, err
	}
	removed, err := collectRemovedTiles(older.IDsInOrder, newest.ByID)
	if err != nil {
		return Changes{}, err
	}
	return Changes{Changed: changed, Removed: removed}, nil
}

func isSupportedTileCompression(compression pmtiles.Compression) bool {
	return compression == pmtiles.CompressionNone || compression == pmtiles.CompressionGzip
}

func collectChangedTiles(olderHashes map[uint64][sha256.Size]byte, newest TileHashes) ([]string, error) {
	changed := make([]string, 0)
	for _, tileID := range newest.IDsInOrder {
		newestHash := newest.ByID[tileID]
		olderHash, existsInOlder := olderHashes[tileID]
		if existsInOlder && olderHash == newestHash {
			continue
		}
		z, x, y, err := pmtiles.TileCoordinates(tileID)
		if err != nil {
			return nil, fmt.Errorf("tile coordinates [tileID=%d]: %w", tileID, err)
		}
		changed = append(changed, formatCoordinates(z, x, y))
	}
	return changed, nil
}

func collectRemovedTiles(olderIDsInOrder []uint64, newestHashes map[uint64][sha256.Size]byte) ([]string, error) {
	removed := make([]string, 0)
	for _, tileID := range olderIDsInOrder {
		if _, existsInNewest := newestHashes[tileID]; existsInNewest {
			continue
		}
		z, x, y, err := pmtiles.TileCoordinates(tileID)
		if err != nil {
			return nil, fmt.Errorf("tile coordinates [tileID=%d]: %w", tileID, err)
		}
		removed = append(removed, formatCoordinates(z, x, y))
	}
	return removed, nil
}

func hashTileContent(data []byte, compression pmtiles.Compression) ([sha256.Size]byte, error) {
	switch compression {
	case pmtiles.CompressionNone:
		return sha256.Sum256(data), nil
	case pmtiles.CompressionGzip:
		gzipReader, err := gzip.NewReader(bytes.NewReader(data))
		if err != nil {
			return [sha256.Size]byte{}, fmt.Errorf("gzip.NewReader: %w", err)
		}
		defer func() { _ = gzipReader.Close() }()
		hasher := sha256.New()
		_, err = io.Copy(hasher, gzipReader)
		if err != nil {
			return [sha256.Size]byte{}, fmt.Errorf("gzip read: %w", err)
		}
		var hash [sha256.Size]byte
		copy(hash[:], hasher.Sum(nil))
		return hash, nil
	default:
		return [sha256.Size]byte{}, fmt.Errorf("unsupported tile compression: %s", compression)
	}
}

func formatCoordinates(z uint8, x, y uint32) string {
	return strconv.FormatUint(uint64(z), 10) + "/" + strconv.FormatUint(uint64(x), 10) + "/" + strconv.FormatUint(uint64(y), 10)
}
