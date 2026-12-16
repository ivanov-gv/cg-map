package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ivanov-gv/cg-map/services/backend/internal/client/pmtiles"
	"github.com/ivanov-gv/cg-map/services/backend/internal/client/pmtiles/pmtilestest"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/mapchange"
)

func TestRunWritesChanges(t *testing.T) {
	directory := t.TempDir()
	olderPath := filepath.Join(directory, "montenegro-0000000000000001.pmtiles")
	newestPath := filepath.Join(directory, "montenegro-0000000000000002.pmtiles")
	writeArchive(t, olderPath, []pmtilestest.Tile{
		{Z: 0, X: 0, Y: 0, Data: []byte("root")},
		{Z: 1, X: 0, Y: 0, Data: []byte("old")},
		{Z: 1, X: 0, Y: 1, Data: []byte("same")},
		{Z: 1, X: 1, Y: 1, Data: []byte("removed")},
	}, pmtilestest.Options{MaxZoom: 1, TileCompression: pmtiles.CompressionNone})
	writeArchive(t, newestPath, []pmtilestest.Tile{
		{Z: 0, X: 0, Y: 0, Data: []byte("root")},
		{Z: 1, X: 0, Y: 0, Data: []byte("new")},
		{Z: 1, X: 0, Y: 1, Data: []byte("same")},
		{Z: 1, X: 1, Y: 0, Data: []byte("added")},
	}, pmtilestest.Options{MaxZoom: 1, TileCompression: pmtiles.CompressionNone})

	outputDirectory := filepath.Join(directory, "changes")
	err := newApp().run(newestPath, outputDirectory, []string{olderPath})
	if err != nil {
		t.Fatalf("run: %v", err)
	}

	outputPath := filepath.Join(outputDirectory, "montenegro-0000000000000001.json")
	data, err := os.ReadFile(outputPath)
	if err != nil {
		t.Fatalf("ReadFile: %v", err)
	}

	info, err := os.Stat(outputPath)
	if err != nil {
		t.Fatalf("Stat: %v", err)
	}
	if info.Mode().Perm() != 0o644 {
		t.Fatalf("mode = %v, want -rw-r--r--", info.Mode().Perm())
	}

	var document map[string]any
	err = json.Unmarshal(data, &document)
	if err != nil {
		t.Fatalf("Unmarshal: %v", err)
	}
	if document["version"] != float64(1) {
		t.Fatalf("version = %v", document["version"])
	}
	if document["from"] != "montenegro-0000000000000001" {
		t.Fatalf("from = %v", document["from"])
	}
	if document["to"] != "montenegro-0000000000000002" {
		t.Fatalf("to = %v", document["to"])
	}
	// Exactly half of the newest tiles changed (2 of 4), so the file is written.
	assertJSONStrings(t, document["changed"], []string{"1/0/0", "1/1/0"})
	assertJSONStrings(t, document["removed"], []string{"1/1/1"})
}

func TestRunSkipsWhenMoreThanHalfChanged(t *testing.T) {
	directory := t.TempDir()
	olderPath := filepath.Join(directory, "montenegro-0000000000000001.pmtiles")
	newestPath := filepath.Join(directory, "montenegro-0000000000000002.pmtiles")
	writeArchive(t, olderPath, []pmtilestest.Tile{
		{Z: 0, X: 0, Y: 0, Data: []byte("same")},
		{Z: 1, X: 0, Y: 0, Data: []byte("old")},
	}, pmtilestest.Options{MaxZoom: 1, TileCompression: pmtiles.CompressionNone})
	writeArchive(t, newestPath, []pmtilestest.Tile{
		{Z: 0, X: 0, Y: 0, Data: []byte("same")},
		{Z: 1, X: 0, Y: 0, Data: []byte("new")},
		{Z: 1, X: 0, Y: 1, Data: []byte("added-b")},
		{Z: 1, X: 1, Y: 1, Data: []byte("added-c")},
	}, pmtilestest.Options{MaxZoom: 1, TileCompression: pmtiles.CompressionNone})

	outputDirectory := filepath.Join(directory, "changes")
	err := os.MkdirAll(outputDirectory, 0o755)
	if err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	staleFile := filepath.Join(outputDirectory, "montenegro-0000000000000001.json")
	err = os.WriteFile(staleFile, []byte(`{"stale":true}`), 0o644)
	if err != nil {
		t.Fatalf("WriteFile: %v", err)
	}

	err = newApp().run(newestPath, outputDirectory, []string{olderPath})
	if err != nil {
		t.Fatalf("run: %v", err)
	}

	_, err = os.Stat(staleFile)
	if !os.IsNotExist(err) {
		t.Fatalf("stale file should be removed, stat err = %v", err)
	}
}

func TestRunRefusesOlderArchiveWithNewestName(t *testing.T) {
	directory := t.TempDir()
	archivePath := filepath.Join(directory, "montenegro-0000000000000001.pmtiles")
	writeArchive(t, archivePath, []pmtilestest.Tile{{Z: 0, X: 0, Y: 0, Data: []byte("x")}}, pmtilestest.Options{MaxZoom: 0, TileCompression: pmtiles.CompressionNone})

	err := newApp().run(archivePath, filepath.Join(directory, "out"), []string{archivePath})
	if err == nil {
		t.Fatal("expected an error")
	}
}

func TestRunRejectsDifferentTileCompression(t *testing.T) {
	directory := t.TempDir()
	olderPath := filepath.Join(directory, "montenegro-0000000000000001.pmtiles")
	newestPath := filepath.Join(directory, "montenegro-0000000000000002.pmtiles")
	writeArchive(t, olderPath, []pmtilestest.Tile{{Z: 0, X: 0, Y: 0, Data: []byte("x")}}, pmtilestest.Options{MaxZoom: 0, TileCompression: pmtiles.CompressionNone})
	writeArchive(t, newestPath, []pmtilestest.Tile{{Z: 0, X: 0, Y: 0, Data: pmtilestest.Gzip([]byte("x"))}}, pmtilestest.Options{MaxZoom: 0, TileCompression: pmtiles.CompressionGzip})

	outputDirectory := filepath.Join(directory, "out")
	err := newApp().run(newestPath, outputDirectory, []string{olderPath})
	if err == nil {
		t.Fatal("expected an error")
	}
	if !strings.Contains(err.Error(), "tile compression differs") {
		t.Fatalf("error = %v, want tile compression reason", err)
	}
	outputPath := filepath.Join(outputDirectory, "montenegro-0000000000000001.json")
	_, err = os.Stat(outputPath)
	if !os.IsNotExist(err) {
		t.Fatalf("changes file should not be written, stat err = %v", err)
	}
}

func TestRunMissingOlderArchiveNamesOpenCall(t *testing.T) {
	directory := t.TempDir()
	newestPath := filepath.Join(directory, "montenegro-0000000000000002.pmtiles")
	missingOlderPath := filepath.Join(directory, "montenegro-0000000000000001.pmtiles")
	writeArchive(t, newestPath, []pmtilestest.Tile{{Z: 0, X: 0, Y: 0, Data: []byte("x")}}, pmtilestest.Options{MaxZoom: 0, TileCompression: pmtiles.CompressionNone})

	err := newApp().run(newestPath, filepath.Join(directory, "out"), []string{missingOlderPath})
	if !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("error = %v, want os.ErrNotExist", err)
	}
	wantError := "pmtiles.Open [path='" + missingOlderPath + "']"
	if !strings.Contains(err.Error(), wantError) {
		t.Fatalf("error = %v, want %q", err, wantError)
	}
}

func TestRunRejectsInvalidReleaseName(t *testing.T) {
	directory := t.TempDir()
	badPath := filepath.Join(directory, "bad-name.pmtiles")
	writeArchive(t, badPath, []pmtilestest.Tile{{Z: 0, X: 0, Y: 0, Data: []byte("x")}}, pmtilestest.Options{MaxZoom: 0, TileCompression: pmtiles.CompressionNone})
	newestPath := filepath.Join(directory, "montenegro-0000000000000002.pmtiles")
	writeArchive(t, newestPath, []pmtilestest.Tile{{Z: 0, X: 0, Y: 0, Data: []byte("x")}}, pmtilestest.Options{MaxZoom: 0, TileCompression: pmtiles.CompressionNone})

	err := newApp().run(newestPath, filepath.Join(directory, "out"), []string{badPath})
	if err == nil {
		t.Fatal("expected an error")
	}
	if err.Error() == "" || !strings.Contains(err.Error(), "bad-name.pmtiles") {
		t.Fatalf("error = %v, want file name", err)
	}
}

func TestToChangesDocumentAlwaysUsesArrays(t *testing.T) {
	document := toChangesDocument(mapchange.Changes{From: "old", To: "new"})
	data, err := json.Marshal(document)
	if err != nil {
		t.Fatalf("Marshal: %v", err)
	}
	want := `{"version":1,"from":"old","to":"new","changed":[],"removed":[]}`
	if string(data) != want {
		t.Fatalf("json = %s, want %s", data, want)
	}
}

func writeArchive(t *testing.T, path string, tiles []pmtilestest.Tile, options pmtilestest.Options) {
	t.Helper()
	data, err := pmtilestest.Build(tiles, options)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	err = os.WriteFile(path, data, 0o600)
	if err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
}

func assertJSONStrings(t *testing.T, value any, want []string) {
	t.Helper()
	items, isArray := value.([]any)
	if !isArray {
		t.Fatalf("value is not an array: %v", value)
	}
	if len(items) != len(want) {
		t.Fatalf("len = %d, want %d (%v)", len(items), len(want), items)
	}
	for index := range want {
		text, isString := items[index].(string)
		if !isString || text != want[index] {
			t.Fatalf("item[%d] = %v, want %q", index, items[index], want[index])
		}
	}
}
