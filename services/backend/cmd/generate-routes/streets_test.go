package main

import (
	"errors"
	"strings"
	"testing"
)

func TestBuildStreetsFiltersKindsAndMapsOneWay(t *testing.T) {
	makeFeature := func(kind, motorVehicle, oneWay, geometryType string) roadFeature {
		return roadFeature{
			Geometry:   roadGeometry{Type: geometryType, Coordinates: []byte(`[[19,42],[19.001,42]]`)},
			Properties: roadProperties{Kind: kind, MotorVehicle: motorVehicle, OneWay: oneWay},
		}
	}
	kinds := []string{"pedestrian", "footway", "path", "track", "cycleway", "steps"}
	features := []roadFeature{
		makeFeature("residential", "yes", "yes", "LineString"),
		makeFeature("residential", "yes", "true", "LineString"),
		makeFeature("residential", "yes", "-1", "LineString"),
		makeFeature("residential", "yes", "1", "LineString"),
		makeFeature("residential", "yes", "no", "LineString"),
		makeFeature("residential", "no", "", "LineString"),
		makeFeature("residential", "yes", "", "MultiLineString"),
	}
	for _, kind := range kinds {
		features = append(features, makeFeature(kind, "yes", "", "LineString"))
	}
	streets, err := buildStreets(sourceRoads{Features: features})
	if err != nil {
		t.Fatal(err)
	}
	if len(streets) != 5 {
		t.Fatalf("buildStreets() returned %d streets, want 5", len(streets))
	}
	wantDirections := []streetDirections{{forward: true}, {forward: true}, {backward: true}, {forward: true}, {forward: true, backward: true}}
	for index, current := range streets {
		if current.IsForward != wantDirections[index].forward || current.IsBackward != wantDirections[index].backward {
			t.Fatalf("street %d directions = (%v, %v), want (%v, %v)", index, current.IsForward, current.IsBackward, wantDirections[index].forward, wantDirections[index].backward)
		}
	}
}

func TestBuildStreetsRejectsShortCoordinates(t *testing.T) {
	feature := roadFeature{
		Geometry:   roadGeometry{Type: "LineString", Coordinates: []byte(`[[19,42],[19]]`)},
		Properties: roadProperties{Kind: "residential"},
	}
	_, err := buildStreets(sourceRoads{Features: []roadFeature{feature}})
	if err == nil {
		t.Fatal("buildStreets() accepted a road point with one coordinate")
	}
	if !strings.Contains(err.Error(), "road point [featureIndex=0, pointIndex=1, coordinates=1]") {
		t.Fatalf("buildStreets() error = %q, want indexed road-point error", err)
	}
	if !errors.Is(err, ErrTooFewRoadPointCoordinates) {
		t.Fatalf("buildStreets() error = %v, want ErrTooFewRoadPointCoordinates", err)
	}
}

type streetDirections struct {
	forward  bool
	backward bool
}
