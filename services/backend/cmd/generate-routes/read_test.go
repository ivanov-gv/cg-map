package main

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestRunIncludesStreetFeatureCountInError(t *testing.T) {
	directory := writePackage(t, "1.2.3", `[]`, `[]`, `[]`, `[]`)
	writeRoads(t, directory, `{"features":[{"geometry":{"type":"LineString","coordinates":[[19,42],[19]]},"properties":{"kind":"residential"}}]}`)

	err := run(directory, filepath.Join(directory, "routes.go"))
	if err == nil {
		t.Fatal("run() accepted a road point with one coordinate")
	}
	wantError := "buildStreets [features=1]: road point [featureIndex=0, pointIndex=1, coordinates=1]"
	if !strings.Contains(err.Error(), wantError) {
		t.Fatalf("run() error = %q, want %q", err, wantError)
	}
}
