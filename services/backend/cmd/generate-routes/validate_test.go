package main

import (
	"errors"
	"strings"
	"testing"
)

func TestValidateRoadsRejectsShortCoordinates(t *testing.T) {
	feature := roadFeature{
		Geometry:   roadGeometry{Type: "LineString", Coordinates: []byte(`[[19,42],[19]]`)},
		Properties: roadProperties{Kind: "residential"},
	}
	_, err := validateRoads(sourceRoads{Features: []roadFeature{feature}})
	if err == nil {
		t.Fatal("validateRoads() accepted a road point with one coordinate")
	}
	if !strings.Contains(err.Error(), "road point [featureIndex=0, pointIndex=1, coordinates=1]") {
		t.Fatalf("validateRoads() error = %q, want indexed road-point error", err)
	}
	if !errors.Is(err, ErrTooFewRoadPointCoordinates) {
		t.Fatalf("validateRoads() error = %v, want ErrTooFewRoadPointCoordinates", err)
	}
}
