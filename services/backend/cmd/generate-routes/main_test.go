package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRunRejectsInvalidPackagesWithoutWritingOutput(t *testing.T) {
	tests := []struct {
		name      string
		version   string
		stops     string
		variants  string
		lines     string
		wantError string
	}{
		{name: "development version", version: "0.0.0-dev", stops: `[]`, variants: `[]`, lines: `[{"entityId":"line","number":"1"}]`, wantError: "refusing repository map-data version"},
		{name: "unknown stop", version: "1.0.0", stops: `[]`, variants: `[{"entityId":"v","directionEntityId":"d","stops":["missing","missing"]}]`, lines: `[{"entityId":"line","number":"1"}]`, wantError: "unknown stop"},
		{name: "missing turn", version: "1.0.0", stops: `[]`, variants: `[{"entityId":"v","directionEntityId":"d","stops":[{},{}]}]`, lines: `[{"entityId":"line","number":"1"}]`, wantError: "neither a stop nor a turn"},
		{name: "short turn", version: "1.0.0", stops: `[]`, variants: `[{"entityId":"v","directionEntityId":"d","stops":[{"turn":[19]},{"turn":[19,42]}]}]`, lines: `[{"entityId":"line","number":"1"}]`, wantError: "turn is not two numbers"},
		{name: "unknown direction", version: "1.0.0", stops: `[]`, variants: `[{"entityId":"v","directionEntityId":"missing","stops":[{"turn":[19,42]},{"turn":[19,43]}]}]`, lines: `[{"entityId":"line","number":"1"}]`, wantError: "unknown direction"},
		{name: "unknown line", version: "1.0.0", stops: `[]`, variants: `[{"entityId":"v","directionEntityId":"d","stops":[{"turn":[19,42]},{"turn":[19,43]}]}]`, lines: `[]`, wantError: "unknown line"},
		{name: "one point", version: "1.0.0", stops: `[]`, variants: `[{"entityId":"v","directionEntityId":"d","stops":[{"turn":[19,42]}]}]`, lines: `[{"entityId":"line","number":"1"}]`, wantError: "fewer than two points"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			directory := writePackage(t, test.version, test.stops, test.variants, `[{"entityId":"d","lineEntityId":"line"}]`, test.lines)
			outputPath := filepath.Join(directory, "routes.json")
			err := run(directory, outputPath)
			if err == nil {
				t.Fatal("run() succeeded")
			}
			if !strings.Contains(err.Error(), test.wantError) {
				t.Fatalf("run() error = %q, want %q", err, test.wantError)
			}
			if _, statError := os.Stat(outputPath); !os.IsNotExist(statError) {
				t.Fatal("run() wrote output")
			}
		})
	}
}

func TestRunWritesSortedRoutes(t *testing.T) {
	directory := writePackage(t, "1.2.3",
		`[{"geometry":{"coordinates":[19.1,42.1]},"properties":{"entityId":"stop-a"}},{"geometry":{"coordinates":[19.3,42.3]},"properties":{"entityId":"stop-b"}}]`,
		`[{"entityId":"v-2","directionEntityId":"d-2","stops":["stop-b","stop-a"]},{"entityId":"v-skip","directionEntityId":"d-skip","stops":["stop-a","stop-b"]},{"entityId":"v-1","directionEntityId":"d-1","stops":["stop-a",{"turn":[19.2,42.2]},"stop-b"]}]`,
		`[{"entityId":"d-2","lineEntityId":"line-2"},{"entityId":"d-skip","lineEntityId":"line-skip"},{"entityId":"d-1","lineEntityId":"line-1"}]`,
		`[{"entityId":"line-2","number":"2"},{"entityId":"line-skip","number":""},{"entityId":"line-1","number":"1"}]`,
	)
	outputPath := filepath.Join(directory, "routes.json")
	if err := run(directory, outputPath); err != nil {
		t.Fatal(err)
	}
	actual, err := os.ReadFile(outputPath)
	if err != nil {
		t.Fatal(err)
	}
	const want = "{\"mapDataVersion\":\"1.2.3\",\"variants\":[{\"line\":\"1\",\"entityId\":\"v-1\",\"path\":[[19.1,42.1],[19.2,42.2],[19.3,42.3]]},{\"line\":\"2\",\"entityId\":\"v-2\",\"path\":[[19.3,42.3],[19.1,42.1]]}]}\n"
	if string(actual) != want {
		t.Fatalf("run() wrote %s, want %s", actual, want)
	}
}

func writePackage(t *testing.T, version, stops, variants, directions, lines string) string {
	t.Helper()
	directory := t.TempDir()
	sources := filepath.Join(directory, "sources")
	if err := os.Mkdir(sources, 0o755); err != nil {
		t.Fatal(err)
	}
	write := func(path, content string) {
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(directory, "package.json"), `{"version":"`+version+`"}`)
	write(filepath.Join(sources, "transport-stops.geojson"), `{"features":`+stops+`}`)
	write(filepath.Join(sources, "transit-routes.json"), `{"lines":`+lines+`,"directions":`+directions+`,"variants":`+variants+`}`)
	return directory
}
