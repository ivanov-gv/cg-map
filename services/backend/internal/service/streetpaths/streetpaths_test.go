package streetpaths

import (
	"testing"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/street"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/geomath"
)

func TestPathFollowsStreetBends(t *testing.T) {
	start := meterPosition(0, 0)
	corner := meterPosition(100, 0)
	end := meterPosition(100, 100)
	service := NewService([]street.Street{{Path: []geo.Position{start, corner, end}, IsForward: true}})

	assertPath(t, service.Path([]geo.Position{start, end}), []geo.Position{start, corner, end})
}

func TestPathDoesNotFollowOneWayStreetBackward(t *testing.T) {
	start := meterPosition(0, 0)
	corner := meterPosition(100, 0)
	end := meterPosition(100, 100)
	service := NewService([]street.Street{{Path: []geo.Position{start, corner, end}, IsForward: true}})

	assertPath(t, service.Path([]geo.Position{end, start}), []geo.Position{end, start})
}

func TestPathChoosesDrivingSideBetweenOneWayCarriageways(t *testing.T) {
	southStart := meterPosition(0, -6)
	southEnd := meterPosition(200, -6)
	northStart := meterPosition(0, 6)
	northEnd := meterPosition(200, 6)
	service := NewService([]street.Street{
		{Path: []geo.Position{southStart, southEnd}, IsBackward: true},
		{Path: []geo.Position{northStart, northEnd}, IsForward: true},
	})
	stops := []geo.Position{meterPosition(0, 0), meterPosition(100, 0), meterPosition(200, 0)}

	path := service.Path(stops)
	if len(path) < 2 {
		t.Fatalf("Path() returned %v, want the north carriageway", path)
	}
	for _, position := range path {
		_, northMetres := geomath.OffsetMetres(southStart, position)
		if northMetres < 10 {
			t.Fatalf("Path() used the wrong carriageway at %+v (%.1f m north of south): %v", position, northMetres, path)
		}
	}
}

func TestPathFallsBackToStraightLineWithoutNearbyStreet(t *testing.T) {
	service := NewService([]street.Street{{
		Path:      []geo.Position{meterPosition(1000, 0), meterPosition(1100, 0)},
		IsForward: true,
	}})
	start := meterPosition(0, 0)
	end := meterPosition(100, 100)

	assertPath(t, service.Path([]geo.Position{start, end}), []geo.Position{start, end})
}

func TestPathUsesStreetAgainAfterLoop(t *testing.T) {
	start := meterPosition(0, 0)
	firstTurn := meterPosition(100, 0)
	secondTurn := meterPosition(100, 100)
	service := NewService([]street.Street{{
		Path:      []geo.Position{start, firstTurn, secondTurn, start, firstTurn},
		IsForward: true,
	}})

	assertPath(t,
		service.Path([]geo.Position{start, firstTurn, secondTurn, start, firstTurn}),
		[]geo.Position{start, firstTurn, secondTurn, start, firstTurn},
	)
}

func assertPath(t *testing.T, actual, want []geo.Position) {
	t.Helper()
	if len(actual) != len(want) {
		t.Fatalf("Path() returned %d points, want %d: %v", len(actual), len(want), actual)
	}
	for index := range want {
		if distanceMetres := geomath.DistanceMetres(actual[index], want[index]); distanceMetres > 0.1 {
			t.Fatalf("Path() point %d is %.3f m from want: got %+v, want %+v", index, distanceMetres, actual[index], want[index])
		}
	}
}

func meterPosition(east, north float64) geo.Position {
	return geomath.Move(geo.Position{Longitude: 19, Latitude: 42}, east, north)
}
