package routes

import (
	"testing"

	generatedRoutes "github.com/ivanov-gv/cg-map/services/backend/gen/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/route"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/geomath"
	"github.com/samber/lo"
)

func TestFollow(t *testing.T) {
	straightLine := []geo.Position{point(19, 42), point(19.001, 42), point(19.001, 42.001)}
	opposite := NewNetwork([]route.Variant{
		{Line: "1", EntityID: "forward", Path: straightLine},
		{Line: "1", EntityID: "reverse", Path: []geo.Position{point(19.001, 42.001), point(19.001, 42), point(19, 42)}},
	})
	forwardOnly := NewNetwork([]route.Variant{{Line: "1", EntityID: "forward", Path: straightLine}})
	loop := NewNetwork([]route.Variant{{
		Line: "loop",
		Path: []geo.Position{point(19, 42), point(19.001, 42), point(19.001, 42.001), point(19, 42.001), point(19, 42.00008), point(19.001, 42.00008)},
	}})
	tests := []struct {
		name        string
		network     *Network
		line        string
		origin      geo.Position
		destination geo.Position
		maxMetres   float64
		wantPath    []geo.Position
	}{
		{
			name: "corner of a turn point in the middle", network: opposite, line: "1",
			origin: point(19.0001, 42), destination: point(19.001, 42.0009), maxMetres: 1000,
			wantPath: []geo.Position{point(19.0001, 42), point(19.001, 42), point(19.001, 42.0009)},
		},
		{
			name: "forward on a street with two opposite variants", network: opposite, line: "1",
			origin: point(19.0001, 42), destination: point(19.0009, 42), maxMetres: 1000,
			wantPath: []geo.Position{point(19.0001, 42), point(19.0009, 42)},
		},
		{
			name: "reverse on a street with two opposite variants", network: opposite, line: "1",
			origin: point(19.0009, 42), destination: point(19.0001, 42), maxMetres: 1000,
			wantPath: []geo.Position{point(19.0009, 42), point(19.0001, 42)},
		},
		{
			name: "uses a later stretch when the route passes the street twice", network: loop, line: "loop",
			origin: point(19.0001, 42.00008), destination: point(19.0009, 42), maxMetres: 1000,
			wantPath: []geo.Position{point(19.0001, 42.00008), point(19.0009, 42.00008)},
		},
		{name: "backwards on the only variant", network: forwardOnly, line: "1", origin: point(19.001, 42.0009), destination: point(19.0001, 42), maxMetres: 1000},
		{name: "longer than max metres", network: forwardOnly, line: "1", origin: point(19.0001, 42), destination: point(19.001, 42.0009), maxMetres: 10},
		{name: "unknown line", network: forwardOnly, line: "missing", origin: point(19.0001, 42), destination: point(19.001, 42.0009), maxMetres: 1000},
		{name: "end 11 metres off the route", network: forwardOnly, line: "1", origin: point(19.0001, 42), destination: geo.Position{Longitude: 19.0005, Latitude: 42.0001}, maxMetres: 1000},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			path, found := test.network.Follow(test.line, test.origin, test.destination, test.maxMetres)
			if test.wantPath == nil {
				if found {
					t.Fatalf("Follow() = %v, found", path)
				}
				return
			}
			if !found {
				t.Fatal("Follow() not found")
			}
			assertPath(t, path, test.wantPath)
		})
	}
}

func TestFollowUsesNearestProjectionAcrossNeighboringSegments(t *testing.T) {
	network := NewNetwork([]route.Variant{{Line: "1", Path: []geo.Position{point(19, 42), point(19.001, 42), point(19.001, 42.001)}}})
	origin, destination := point(19.001, 42), point(19.001, 42.000081)
	path, found := network.Follow("1", origin, destination, 1000)
	if !found {
		t.Fatal("Follow() not found")
	}
	assertPath(t, path, []geo.Position{origin, destination})
}

func TestFollowLeavesDeadEndForwards(t *testing.T) {
	deadEnd := NewNetwork([]route.Variant{{
		Line: "1",
		Path: []geo.Position{point(19, 42), point(19.003, 42), point(19, 42)},
	}})
	for _, origin := range []geo.Position{point(19.002, 42), point(19.00275, 42)} {
		destination := point(19.001, 42)
		path, found := deadEnd.Follow("1", origin, destination, 1000)
		if !found {
			t.Fatalf("Follow(%v -> %v) not found", origin, destination)
		}
		assertPath(t, path, []geo.Position{origin, destination})
	}

	generatedNetwork := NewNetwork(generatedRoutes.Variants)
	line4Path, found := generatedNetwork.Follow("4", point(19.24680, 42.44030), point(19.24736, 42.44139), 1000)
	if !found {
		t.Fatal("Follow() not found on line 4")
	}
	lengthMetres := pathLengthMetres(line4Path)
	if lengthMetres < 125 || lengthMetres > 135 {
		t.Fatalf("line 4 dead-end exit length = %.1f m, want ~130 m: %v", lengthMetres, line4Path)
	}
}

func TestFollowChoosesShortestMatch(t *testing.T) {
	network := NewNetwork([]route.Variant{
		{Line: "1", EntityID: "medium-detour", Path: []geo.Position{point(19, 42), point(19, 42.001), point(19.001, 42.001), point(19.001, 42)}},
		{Line: "1", EntityID: "direct", Path: []geo.Position{point(19, 42), point(19.001, 42)}},
		{Line: "1", EntityID: "long-detour", Path: []geo.Position{point(19, 42), point(19, 42.002), point(19.001, 42.002), point(19.001, 42)}},
	})
	origin, destination := point(19.0001, 42), point(19.0009, 42)
	path, found := network.Follow("1", origin, destination, 1000)
	if !found {
		t.Fatal("Follow() not found")
	}
	assertPath(t, path, []geo.Position{origin, destination})
}

func TestPlace(t *testing.T) {
	network := NewNetwork([]route.Variant{{Line: "1", Path: []geo.Position{point(19, 42), point(19.001, 42)}}})
	tests := []struct {
		name         string
		line         string
		position     geo.Position
		wantFound    bool
		wantPosition geo.Position
	}{
		{name: "9 metres beside the route is placed on it", line: "1", position: geo.Position{Longitude: 19.0005, Latitude: 42.000081}, wantFound: true, wantPosition: point(19.0005, 42)},
		{name: "11 metres beside the route is not placed", line: "1", position: geo.Position{Longitude: 19.0005, Latitude: 42.000099}},
		{name: "unknown line is not placed", line: "missing", position: point(19.0005, 42)},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			actual, found := network.Place(test.line, test.position)
			if found != test.wantFound {
				t.Fatalf("Place() found = %v, want %v", found, test.wantFound)
			}
			if test.wantFound {
				assertPosition(t, actual, test.wantPosition)
			}
		})
	}
}

func TestGeneratedData(t *testing.T) {
	variants := generatedRoutes.Variants
	if len(variants) == 0 {
		t.Fatal("generated route data is empty")
	}
	var previous route.Variant
	hasPrevious := false
	for _, current := range variants {
		if len(current.Path) < 2 {
			t.Fatalf("route %q has %d path points, want at least two", current.EntityID, len(current.Path))
		}
		if hasPrevious && (previous.Line > current.Line || previous.Line == current.Line && previous.EntityID > current.EntityID) {
			t.Fatal("generated route data is not sorted")
		}
		previous = current
		hasPrevious = true
	}
}

func pathLengthMetres(path []geo.Position) float64 {
	totalMetres := 0.0
	for _, endpoints := range lo.Window(path, segmentEndpointCount) {
		start, _ := lo.First(endpoints)
		end, _ := lo.Last(endpoints)
		totalMetres += geomath.DistanceMetres(start, end)
	}
	return totalMetres
}

func assertPath(t *testing.T, actual, want []geo.Position) {
	t.Helper()
	if len(actual) != len(want) {
		t.Fatalf("path length = %d, want %d: %v", len(actual), len(want), actual)
	}
	for index := range want {
		assertPosition(t, actual[index], want[index])
	}
}

func assertPosition(t *testing.T, actual, want geo.Position) {
	t.Helper()
	const toleranceMetres = 1
	distanceMetres := geomath.DistanceMetres(actual, want)
	if distanceMetres > toleranceMetres {
		t.Fatalf("position = %v, want %v (%.2f m away)", actual, want, distanceMetres)
	}
}

func point(longitude, latitude float64) geo.Position {
	return geo.Position{Longitude: longitude, Latitude: latitude}
}
