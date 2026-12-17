// Package mapchanges compares PMTiles archives and reports which tiles changed between releases.
package mapchanges

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"fmt"
	"io"
	"strconv"

	"github.com/ivanov-gv/cg-map/services/backend/internal/client/pmtiles"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/mapchange"
)

// Service compares decompressed tile contents between archives.
type Service struct{}

// NewService creates a map changes service.
func NewService() *Service {
	return &Service{}
}

// CollectTileHashes reads all tiles from an archive and returns their decompressed-content hashes.
func (s *Service) CollectTileHashes(archive *pmtiles.Archive) (mapchange.TileHashes, error) {
	tileCompression := archive.Header().TileCompression
	if !isSupportedTileCompression(tileCompression) {
		return mapchange.TileHashes{}, fmt.Errorf("tile compression [compression='%s']: %w", tileCompression, ErrUnsupportedTileCompression)
	}
	hashesByTileID := make(mapchange.TileIDToHash)
	tileIDsInOrder := make([]uint64, 0)
	for tile, err := range archive.Tiles() {
		if err != nil {
			return mapchange.TileHashes{}, fmt.Errorf("archive.Tiles: %w", err)
		}
		tileID, err := pmtiles.TileID(tile.Z, tile.X, tile.Y)
		if err != nil {
			return mapchange.TileHashes{}, fmt.Errorf("pmtiles.TileID [z=%d, x=%d, y=%d]: %w", tile.Z, tile.X, tile.Y, err)
		}
		contentHash, err := s.hashTileContent(tile.Data, tileCompression)
		if err != nil {
			return mapchange.TileHashes{}, fmt.Errorf("s.hashTileContent [z=%d, x=%d, y=%d]: %w", tile.Z, tile.X, tile.Y, err)
		}
		hashesByTileID[tileID] = contentHash
		tileIDsInOrder = append(tileIDsInOrder, tileID)
	}
	return mapchange.TileHashes{ByID: hashesByTileID, IDsInOrder: tileIDsInOrder}, nil
}

// Compare returns the tile coordinates that differ between two hashed archives.
// Changed contains tiles whose content differs or that are new in newest.
// Removed contains tiles only in previous. Both lists are in tile ID order.
func (s *Service) Compare(previous, newest mapchange.TileHashes) (mapchange.Changes, error) {
	changed, err := collectChangedTiles(previous.ByID, newest)
	if err != nil {
		return mapchange.Changes{}, fmt.Errorf(
			"collectChangedTiles [previous tiles=%d, newest tiles=%d]: %w",
			len(previous.IDsInOrder), len(newest.IDsInOrder), err,
		)
	}
	removed, err := collectRemovedTiles(previous.IDsInOrder, newest.ByID)
	if err != nil {
		return mapchange.Changes{}, fmt.Errorf(
			"collectRemovedTiles [previous tiles=%d, newest tiles=%d]: %w",
			len(previous.IDsInOrder), len(newest.IDsInOrder), err,
		)
	}
	return mapchange.Changes{Changed: changed, Removed: removed}, nil
}

func isSupportedTileCompression(compression pmtiles.Compression) bool {
	return compression == pmtiles.CompressionNone || compression == pmtiles.CompressionGzip
}

func collectChangedTiles(previousHashes mapchange.TileIDToHash, newest mapchange.TileHashes) ([]string, error) {
	changed := make([]string, 0)
	for _, tileID := range newest.IDsInOrder {
		newestHash := newest.ByID[tileID]
		previousHash, existsInPrevious := previousHashes[tileID]
		if existsInPrevious && previousHash == newestHash {
			continue
		}
		z, x, y, err := pmtiles.TileCoordinates(tileID)
		if err != nil {
			return nil, fmt.Errorf("pmtiles.TileCoordinates [tileID=%d]: %w", tileID, err)
		}
		changed = append(changed, formatCoordinates(z, x, y))
	}
	return changed, nil
}

func collectRemovedTiles(previousIDsInOrder []uint64, newestHashes mapchange.TileIDToHash) ([]string, error) {
	removed := make([]string, 0)
	for _, tileID := range previousIDsInOrder {
		if _, existsInNewest := newestHashes[tileID]; existsInNewest {
			continue
		}
		z, x, y, err := pmtiles.TileCoordinates(tileID)
		if err != nil {
			return nil, fmt.Errorf("pmtiles.TileCoordinates [tileID=%d]: %w", tileID, err)
		}
		removed = append(removed, formatCoordinates(z, x, y))
	}
	return removed, nil
}

func (s *Service) hashTileContent(data []byte, compression pmtiles.Compression) ([sha256.Size]byte, error) {
	switch compression {
	case pmtiles.CompressionNone:
		return sha256.Sum256(data), nil
	case pmtiles.CompressionGzip:
		gzipReader, err := gzip.NewReader(bytes.NewReader(data))
		if err != nil {
			return [sha256.Size]byte{}, fmt.Errorf("gzip.NewReader [bytes=%d]: %w", len(data), err)
		}
		defer func() { _ = gzipReader.Close() }()
		hasher := sha256.New()
		_, err = io.Copy(hasher, gzipReader)
		if err != nil {
			return [sha256.Size]byte{}, fmt.Errorf("io.Copy [bytes=%d]: %w", len(data), err)
		}
		var hash [sha256.Size]byte
		copy(hash[:], hasher.Sum(nil))
		return hash, nil
	default:
		return [sha256.Size]byte{}, fmt.Errorf("tile compression [compression='%s']: %w", compression, ErrUnsupportedTileCompression)
	}
}

func formatCoordinates(z uint8, x, y uint32) string {
	return strconv.FormatUint(uint64(z), 10) + "/" + strconv.FormatUint(uint64(x), 10) + "/" + strconv.FormatUint(uint64(y), 10)
}
