package main

import (
	"errors"
	"strings"
	"testing"

	"github.com/samber/mo"
)

func TestBuildStreetsFiltersKindsAndMapsOneWay(t *testing.T) {
	oneWayTag := func(value string) mo.Option[string] {
		return mo.Some(value)
	}
	makeFeature := func(kind, motorVehicle string, oneWay mo.Option[string], junction, geometryType string) roadFeature {
		return roadFeature{
			Geometry:   roadGeometry{Type: geometryType, Coordinates: []byte(`[[19,42],[19.001,42]]`)},
			Properties: roadProperties{Kind: kind, MotorVehicle: motorVehicle, OneWay: oneWay, Junction: junction},
		}
	}
	kinds := []string{"pedestrian", "footway", "path", "track", "cycleway", "steps"}
	features := []roadFeature{
		makeFeature("residential", "yes", mo.None[string](), "roundabout", "LineString"),
		makeFeature("residential", "yes", oneWayTag("no"), "roundabout", "LineString"),
		makeFeature("residential", "yes", oneWayTag("-1"), "roundabout", "LineString"),
		makeFeature("motorway", "yes", mo.None[string](), "", "LineString"),
		makeFeature("motorway_link", "yes", mo.None[string](), "", "LineString"),
		makeFeature("residential", "yes", oneWayTag(""), "roundabout", "LineString"),
		makeFeature("residential", "yes", oneWayTag("yes"), "", "LineString"),
		makeFeature("residential", "yes", oneWayTag("true"), "", "LineString"),
		makeFeature("residential", "yes", oneWayTag("-1"), "", "LineString"),
		makeFeature("residential", "yes", oneWayTag("1"), "", "LineString"),
		makeFeature("residential", "yes", oneWayTag("no"), "", "LineString"),
		makeFeature("residential", "no", mo.None[string](), "", "LineString"),
		makeFeature("residential", "yes", mo.None[string](), "", "MultiLineString"),
	}
	for _, kind := range kinds {
		features = append(features, makeFeature(kind, "yes", mo.None[string](), "", "LineString"))
	}
	validatedRoads, err := validateRoads(sourceRoads{Features: features})
	if err != nil {
		t.Fatal(err)
	}
	streets := mapStreets(validatedRoads)
	if len(streets) != 11 {
		t.Fatalf("mapStreets() returned %d streets, want 11", len(streets))
	}
	wantDirections := []streetDirections{
		{forward: true},
		{forward: true, backward: true},
		{backward: true},
		{forward: true},
		{forward: true},
		{forward: true, backward: true},
		{forward: true},
		{forward: true},
		{backward: true},
		{forward: true},
		{forward: true, backward: true},
	}
	for index, current := range streets {
		want := wantDirections[index]
		isExpectedDirection := current.IsForward == want.forward && current.IsBackward == want.backward
		if !isExpectedDirection {
			t.Fatalf("street %d directions = (%v, %v), want (%v, %v)", index, current.IsForward, current.IsBackward, want.forward, want.backward)
		}
	}
}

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

type streetDirections struct {
	forward  bool
	backward bool
}
