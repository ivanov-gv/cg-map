package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/ivanov-gv/cg-map/services/backend/internal/client/pmtiles"
	"github.com/ivanov-gv/cg-map/services/backend/internal/client/pmtiles/pmtilestest"
)

func TestRunRejectsMissingFlags(t *testing.T) {
	tests := []struct {
		name            string
		newestPath      string
		previousPath    string
		outputDirectory string
	}{
		{name: "-newest", previousPath: "previous", outputDirectory: "output"},
		{name: "-previous", newestPath: "newest", outputDirectory: "output"},
		{name: "-output", newestPath: "newest", previousPath: "previous"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			err := newApp().run(test.previousPath, test.newestPath, test.outputDirectory, nil)
			if !errors.Is(err, ErrMissingFlag) {
				t.Fatalf("error = %v, want ErrMissingFlag", err)
			}
			wantError := "validateInputs [previousPath='" + test.previousPath + "', newestPath='" + test.newestPath + "', outputDirectory='" + test.outputDirectory + "', arguments=0]: flag [name='" + test.name + "']: required flag is missing"
			if err.Error() != wantError {
				t.Fatalf("error = %q, want %q", err, wantError)
			}
		})
	}
}

func TestRunRejectsUnexpectedArguments(t *testing.T) {
	err := newApp().run("previous", "newest", "output", []string{"positional.pmtiles"})
	if !errors.Is(err, ErrUnexpectedArguments) {
		t.Fatalf("error = %v, want ErrUnexpectedArguments", err)
	}
	wantError := "validateInputs [previousPath='previous', newestPath='newest', outputDirectory='output', arguments=1]: arguments [count=1]: unexpected positional arguments"
	if err.Error() != wantError {
		t.Fatalf("error = %q, want %q", err, wantError)
	}
}

func TestRunWritesChanges(t *testing.T) {
	directory := t.TempDir()
	previousPath := filepath.Join(directory, "montenegro-0000000000000001.pmtiles")
	newestPath := filepath.Join(directory, "montenegro-0000000000000002.pmtiles")
	writeArchive(t, previousPath, []pmtilestest.Tile{
		{Z: 0, X: 0, Y: 0, Data: []byte("root")},
		{Z: 1, X: 0, Y: 0, Data: []byte("old")},
		{Z: 1, X: 0, Y: 1, Data: []byte("same")},
		{Z: 1, X: 1, Y: 1, Data: []byte("removed")},
		{Z: 2, X: 0, Y: 0, Data: []byte("shared")},
	}, pmtilestest.Options{MaxZoom: 2, TileCompression: pmtiles.CompressionNone})
	writeArchive(t, newestPath, []pmtilestest.Tile{
		{Z: 0, X: 0, Y: 0, Data: []byte("root")},
		{Z: 1, X: 0, Y: 0, Data: []byte("new")},
		{Z: 1, X: 0, Y: 1, Data: []byte("same")},
		{Z: 1, X: 1, Y: 0, Data: []byte("added")},
		{Z: 2, X: 0, Y: 0, Data: []byte("shared")},
		{Z: 2, X: 0, Y: 1, Data: []byte("added-b")},
	}, pmtilestest.Options{MaxZoom: 2, TileCompression: pmtiles.CompressionNone})

	outputDirectory := filepath.Join(directory, "changes")
	if err := os.MkdirAll(outputDirectory, 0o755); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	earlierReleaseFile := filepath.Join(outputDirectory, "montenegro-0000000000000000.json")
	earlierReleaseContents := []byte(`{"earlier":true}`)
	if err := os.WriteFile(earlierReleaseFile, earlierReleaseContents, 0o644); err != nil {
		t.Fatalf("WriteFile earlier release: %v", err)
	}
	err := newApp().run(previousPath, newestPath, outputDirectory, nil)
	if err != nil {
		t.Fatalf("run: %v", err)
	}

	outputPath := filepath.Join(outputDirectory, "montenegro-0000000000000001.json")
	assertChangesFile(t, outputPath, "montenegro-0000000000000001", "montenegro-0000000000000002", earlierReleaseFile, earlierReleaseContents)
}

func assertChangesFile(t *testing.T, outputPath, previousName, newestName, earlierReleaseFile string, earlierReleaseContents []byte) {
	t.Helper()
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
	if document["from"] != previousName {
		t.Fatalf("from = %v", document["from"])
	}
	if document["to"] != newestName {
		t.Fatalf("to = %v", document["to"])
	}
	// 3 of 6 newest tiles is exactly half, but 3 of 5 previous tiles would be over half.
	assertJSONStrings(t, document["changed"], []string{"1/0/0", "1/1/0", "2/0/1"})
	assertJSONStrings(t, document["removed"], []string{"1/1/1"})

	gotEarlierReleaseContents, err := os.ReadFile(earlierReleaseFile)
	if err != nil {
		t.Fatalf("ReadFile earlier release: %v", err)
	}
	if !bytes.Equal(gotEarlierReleaseContents, earlierReleaseContents) {
		t.Fatalf("earlier release file = %q, want %q", gotEarlierReleaseContents, earlierReleaseContents)
	}
	entries, err := os.ReadDir(filepath.Dir(outputPath))
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	for _, entry := range entries {
		if strings.HasSuffix(entry.Name(), ".tmp") {
			t.Fatalf("temporary file remains: %s", entry.Name())
		}
	}
}

func TestRunWritesEmptyChangeArrays(t *testing.T) {
	tests := []struct {
		name        string
		newestTiles []pmtilestest.Tile
		wantChanged []string
	}{
		{
			name: "nothing removed",
			newestTiles: []pmtilestest.Tile{
				{Z: 0, X: 0, Y: 0, Data: []byte("root")},
				{Z: 1, X: 0, Y: 0, Data: []byte("added")},
			},
			wantChanged: []string{"1/0/0"},
		},
		{
			name: "nothing changed",
			newestTiles: []pmtilestest.Tile{
				{Z: 0, X: 0, Y: 0, Data: []byte("root")},
			},
			wantChanged: []string{},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			directory := t.TempDir()
			previousPath := filepath.Join(directory, "montenegro-0000000000000001.pmtiles")
			newestPath := filepath.Join(directory, "montenegro-0000000000000002.pmtiles")
			previousTiles := []pmtilestest.Tile{{Z: 0, X: 0, Y: 0, Data: []byte("root")}}
			options := pmtilestest.Options{MaxZoom: 1, TileCompression: pmtiles.CompressionNone}
			writeArchive(t, previousPath, previousTiles, options)
			writeArchive(t, newestPath, test.newestTiles, options)

			outputDirectory := filepath.Join(directory, "changes")
			if err := newApp().run(previousPath, newestPath, outputDirectory, nil); err != nil {
				t.Fatalf("run: %v", err)
			}
			data, err := os.ReadFile(filepath.Join(outputDirectory, "montenegro-0000000000000001.json"))
			if err != nil {
				t.Fatalf("ReadFile: %v", err)
			}
			var document map[string]any
			if err := json.Unmarshal(data, &document); err != nil {
				t.Fatalf("Unmarshal: %v", err)
			}
			assertJSONStrings(t, document["changed"], test.wantChanged)
			assertJSONStrings(t, document["removed"], []string{})
		})
	}
}

func TestRunSkipsWhenMoreThanHalfChanged(t *testing.T) {
	// 3 of 4 newest tiles is over half, but 3 of 6 previous tiles would not be.
	directory := t.TempDir()
	previousPath := filepath.Join(directory, "montenegro-0000000000000001.pmtiles")
	newestPath := filepath.Join(directory, "montenegro-0000000000000002.pmtiles")
	writeArchive(t, previousPath, []pmtilestest.Tile{
		{Z: 0, X: 0, Y: 0, Data: []byte("same")},
		{Z: 1, X: 0, Y: 0, Data: []byte("old")},
		{Z: 1, X: 0, Y: 1, Data: []byte("old-b")},
		{Z: 1, X: 1, Y: 1, Data: []byte("old-c")},
		{Z: 2, X: 0, Y: 0, Data: []byte("removed-a")},
		{Z: 2, X: 0, Y: 1, Data: []byte("removed-b")},
	}, pmtilestest.Options{MaxZoom: 2, TileCompression: pmtiles.CompressionNone})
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
	earlierReleaseFile := filepath.Join(outputDirectory, "montenegro-0000000000000000.json")
	earlierReleaseContents := []byte(`{"earlier":true}`)
	err = os.WriteFile(earlierReleaseFile, earlierReleaseContents, 0o644)
	if err != nil {
		t.Fatalf("WriteFile: %v", err)
	}

	err = newApp().run(previousPath, newestPath, outputDirectory, nil)
	if err != nil {
		t.Fatalf("run: %v", err)
	}

	_, err = os.Stat(staleFile)
	if !os.IsNotExist(err) {
		t.Fatalf("stale file should be removed, stat err = %v", err)
	}
	gotEarlierReleaseContents, err := os.ReadFile(earlierReleaseFile)
	if err != nil {
		t.Fatalf("ReadFile earlier release: %v", err)
	}
	if !bytes.Equal(gotEarlierReleaseContents, earlierReleaseContents) {
		t.Fatalf("earlier release file = %q, want %q", gotEarlierReleaseContents, earlierReleaseContents)
	}
}

func TestRunRefusesPreviousArchiveWithNewestName(t *testing.T) {
	directory := t.TempDir()
	archivePath := filepath.Join(directory, "montenegro-0000000000000001.pmtiles")
	writeArchive(t, archivePath, []pmtilestest.Tile{{Z: 0, X: 0, Y: 0, Data: []byte("x")}}, pmtilestest.Options{MaxZoom: 0, TileCompression: pmtiles.CompressionNone})

	err := newApp().run(archivePath, archivePath, filepath.Join(directory, "out"), nil)
	if err == nil {
		t.Fatal("expected an error")
	}
	if !errors.Is(err, ErrSameReleaseName) {
		t.Fatalf("error = %v, want ErrSameReleaseName", err)
	}
}

func TestRunRejectsDifferentTileCompression(t *testing.T) {
	directory := t.TempDir()
	previousPath := filepath.Join(directory, "montenegro-0000000000000001.pmtiles")
	newestPath := filepath.Join(directory, "montenegro-0000000000000002.pmtiles")
	writeArchive(t, previousPath, []pmtilestest.Tile{{Z: 0, X: 0, Y: 0, Data: []byte("x")}}, pmtilestest.Options{MaxZoom: 0, TileCompression: pmtiles.CompressionNone})
	writeArchive(t, newestPath, []pmtilestest.Tile{{Z: 0, X: 0, Y: 0, Data: pmtilestest.Gzip([]byte("x"))}}, pmtilestest.Options{MaxZoom: 0, TileCompression: pmtiles.CompressionGzip})

	outputDirectory := filepath.Join(directory, "out")
	err := newApp().run(previousPath, newestPath, outputDirectory, nil)
	if err == nil {
		t.Fatal("expected an error")
	}
	if !errors.Is(err, ErrDifferentTileCompression) {
		t.Fatalf("error = %v, want ErrDifferentTileCompression", err)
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

func TestRunMissingPreviousArchiveNamesOpenCall(t *testing.T) {
	directory := t.TempDir()
	newestPath := filepath.Join(directory, "montenegro-0000000000000002.pmtiles")
	missingPreviousPath := filepath.Join(directory, "montenegro-0000000000000001.pmtiles")
	writeArchive(t, newestPath, []pmtilestest.Tile{{Z: 0, X: 0, Y: 0, Data: []byte("x")}}, pmtilestest.Options{MaxZoom: 0, TileCompression: pmtiles.CompressionNone})

	err := newApp().run(missingPreviousPath, newestPath, filepath.Join(directory, "out"), nil)
	if !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("error = %v, want os.ErrNotExist", err)
	}
	wantError := "pmtiles.Open [previousPath='" + missingPreviousPath + "']"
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

	err := newApp().run(badPath, newestPath, filepath.Join(directory, "out"), nil)
	if err == nil {
		t.Fatal("expected an error")
	}
	if !errors.Is(err, ErrInvalidReleaseName) {
		t.Fatalf("error = %v, want ErrInvalidReleaseName", err)
	}
	if err.Error() == "" || !strings.Contains(err.Error(), "bad-name.pmtiles") {
		t.Fatalf("error = %v, want file name", err)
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
	got := make([]string, 0, len(items))
	for _, item := range items {
		text, isString := item.(string)
		if !isString {
			t.Fatalf("item = %v, want string", item)
		}
		got = append(got, text)
	}
	if !slices.Equal(got, want) {
		t.Fatalf("items = %v, want %v", got, want)
	}
}
