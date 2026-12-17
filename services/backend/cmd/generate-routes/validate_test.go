package main

import (
	"encoding/json"
	"testing"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/streetpaths"
)

func TestValidateVariantWrapsStepErrors(t *testing.T) {
	tests := []struct {
		name      string
		stops     []json.RawMessage
		wantError string
	}{
		{
			name:      "resolve stops",
			stops:     []json.RawMessage{json.RawMessage(`"missing"`)},
			wantError: "resolveStops [variantId='variant', stops=1]: validateRoutePoint [stopIndex=0]: stop [entityId='missing']: unknown stop",
		},
		{
			name:      "build street path",
			stops:     []json.RawMessage{json.RawMessage(`{"turn":[19,42]}`)},
			wantError: "buildStreetPath [stops=1]: stops [count=1]: fewer than two points",
		},
		{
			name: "validate path",
			stops: []json.RawMessage{
				json.RawMessage(`{"turn":[19,42]}`),
				json.RawMessage(`{"turn":[19,42]}`),
			},
			wantError: "validatePath [points=1]: path [points=1]: fewer than two points",
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			source := sourceVariant{EntityID: "variant", DirectionEntityID: "direction", Stops: test.stops}
			indexes := indexes{
				directionLines: map[string]string{"direction": "line"},
				lineNumbers:    map[string]string{"line": "1"},
				positions:      map[string]geo.Position{},
			}
			_, _, err := validateVariant(source, indexes, streetpaths.NewService(nil))
			if err == nil {
				t.Fatal("validateVariant() succeeded")
			}
			if err.Error() != test.wantError {
				t.Fatalf("validateVariant() error = %q, want %q", err, test.wantError)
			}
		})
	}
}
