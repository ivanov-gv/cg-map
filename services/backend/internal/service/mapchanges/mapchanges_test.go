package mapchanges_test

import (
	"bytes"
	"compress/gzip"
	"errors"
	"fmt"
	"testing"

	"github.com/ivanov-gv/cg-map/services/backend/internal/client/pmtiles"
	"github.com/ivanov-gv/cg-map/services/backend/internal/client/pmtiles/pmtilestest"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/mapchange"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/mapchanges"
)

func TestCompare(t *testing.T) {
	older := buildArchive(t, []pmtilestest.Tile{
		{Z: 0, X: 0, Y: 0, Data: []byte("root")},
		{Z: 1, X: 0, Y: 0, Data: []byte("same")},
		{Z: 1, X: 1, Y: 0, Data: []byte("old")},
		{Z: 2, X: 0, Y: 0, Data: []byte("removed")},
	}, pmtilestest.Options{MaxZoom: 2, TileCompression: pmtiles.CompressionNone})

	newest := buildArchive(t, []pmtilestest.Tile{
		{Z: 0, X: 0, Y: 0, Data: []byte("root")},
		{Z: 1, X: 0, Y: 0, Data: []byte("same")},
		{Z: 1, X: 1, Y: 0, Data: []byte("new")},
		{Z: 2, X: 1, Y: 0, Data: []byte("added")},
	}, pmtilestest.Options{MaxZoom: 2, TileCompression: pmtiles.CompressionNone})

	changes, err := compareArchives(older, newest)
	if err != nil {
		t.Fatalf("Compare: %v", err)
	}

	assertStringSlicesEqual(t, "Changed", changes.Changed, []string{"1/1/0", "2/1/0"})
	assertStringSlicesEqual(t, "Removed", changes.Removed, []string{"2/0/0"})
}

func TestCompareMovedButEqual(t *testing.T) {
	// Same coordinate content, but stored at different offsets because another tile was added.
	older := buildArchive(t, []pmtilestest.Tile{
		{Z: 1, X: 0, Y: 0, Data: []byte("shared")},
		{Z: 1, X: 1, Y: 0, Data: []byte("stable")},
	}, pmtilestest.Options{MaxZoom: 1, TileCompression: pmtiles.CompressionNone})
	newest := buildArchive(t, []pmtilestest.Tile{
		{Z: 0, X: 0, Y: 0, Data: []byte("prefix")},
		{Z: 1, X: 0, Y: 0, Data: []byte("shared")},
		{Z: 1, X: 1, Y: 0, Data: []byte("stable")},
	}, pmtilestest.Options{MaxZoom: 1, TileCompression: pmtiles.CompressionNone})

	changes, err := compareArchives(older, newest)
	if err != nil {
		t.Fatalf("Compare: %v", err)
	}

	assertStringSlicesEqual(t, "Changed", changes.Changed, []string{"0/0/0"})
	assertStringSlicesEqual(t, "Removed", changes.Removed, []string{})
}

func TestCompareRecompressedButEqual(t *testing.T) {
	tileContent := bytes.Repeat([]byte("water-land-park-road-"), 64)
	older := buildArchive(t, []pmtilestest.Tile{
		{Z: 1, X: 0, Y: 0, Data: gzipWithLevel(t, tileContent, gzip.BestSpeed)},
	}, pmtilestest.Options{MaxZoom: 1, TileCompression: pmtiles.CompressionGzip})
	newest := buildArchive(t, []pmtilestest.Tile{
		{Z: 1, X: 0, Y: 0, Data: gzipWithLevel(t, tileContent, gzip.BestCompression)},
	}, pmtilestest.Options{MaxZoom: 1, TileCompression: pmtiles.CompressionGzip})

	changes, err := compareArchives(older, newest)
	if err != nil {
		t.Fatalf("Compare: %v", err)
	}

	assertStringSlicesEqual(t, "Changed", changes.Changed, []string{})
	assertStringSlicesEqual(t, "Removed", changes.Removed, []string{})
}

func TestCollectTileHashesRejectsUnsupportedCompression(t *testing.T) {
	archive := buildArchive(t, []pmtilestest.Tile{{Z: 0, X: 0, Y: 0, Data: []byte("x")}}, pmtilestest.Options{MaxZoom: 0, TileCompression: pmtiles.CompressionBrotli})
	service := mapchanges.NewService()
	_, err := service.CollectTileHashes(archive)
	if !errors.Is(err, mapchanges.ErrUnsupportedTileCompression) {
		t.Fatalf("error = %v, want ErrUnsupportedTileCompression", err)
	}
}

func compareArchives(older, newest *pmtiles.Archive) (mapchange.Changes, error) {
	service := mapchanges.NewService()
	olderHashes, err := service.CollectTileHashes(older)
	if err != nil {
		return mapchange.Changes{}, fmt.Errorf("service.CollectTileHashes [archive='older']: %w", err)
	}
	newestHashes, err := service.CollectTileHashes(newest)
	if err != nil {
		return mapchange.Changes{}, fmt.Errorf("service.CollectTileHashes [archive='newest']: %w", err)
	}
	changes, err := service.Compare(olderHashes, newestHashes)
	if err != nil {
		return mapchange.Changes{}, fmt.Errorf(
			"service.Compare [older tiles=%d, newest tiles=%d]: %w",
			len(olderHashes.IDsInOrder), len(newestHashes.IDsInOrder), err,
		)
	}
	return changes, nil
}

func buildArchive(t *testing.T, tiles []pmtilestest.Tile, options pmtilestest.Options) *pmtiles.Archive {
	t.Helper()
	data, err := pmtilestest.Build(tiles, options)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	archive, err := pmtiles.NewArchive(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatalf("NewArchive: %v", err)
	}
	return archive
}

func gzipWithLevel(t *testing.T, data []byte, level int) []byte {
	t.Helper()
	var buffer bytes.Buffer
	writer, err := gzip.NewWriterLevel(&buffer, level)
	if err != nil {
		t.Fatalf("gzip.NewWriterLevel: %v", err)
	}
	_, err = writer.Write(data)
	if err != nil {
		t.Fatalf("gzip write: %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("gzip close: %v", err)
	}
	return buffer.Bytes()
}

func assertStringSlicesEqual(t *testing.T, name string, got, want []string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("%s = %v, want %v", name, got, want)
	}
	for index := range want {
		if got[index] != want[index] {
			t.Fatalf("%s = %v, want %v", name, got, want)
		}
	}
}
