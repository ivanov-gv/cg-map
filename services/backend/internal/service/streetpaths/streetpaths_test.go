package streetpaths

import (
	"testing"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/street"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/geomath"
	"github.com/samber/mo"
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

func TestShortestDistancesPopsNearestStreetNodeFirst(t *testing.T) {
	start := meterPosition(0, 0)
	longTurn := meterPosition(0, 100)
	shortTurn := meterPosition(50, 0)
	end := meterPosition(100, 0)
	service := NewService([]street.Street{
		{Path: []geo.Position{start, longTurn, end}, IsForward: true},
		{Path: []geo.Position{start, shortTurn, end}, IsForward: true},
	})
	startNode := nodeIDAt(service, start)
	endNode := nodeIDAt(service, end)
	if startNode < 0 || endNode < 0 {
		t.Fatal("competing streets did not create both route endpoints")
	}
	maximumDistanceMetres := 300.0
	distances, _ := service.shortestDistances(startNode, 0, map[int]struct{}{endNode: {}}, maximumDistanceMetres)
	wantDistanceMetres := distanceMetres(project(start), project(shortTurn)) + distanceMetres(project(shortTurn), project(end))
	if got := distances[endNode]; got-wantDistanceMetres > 0.1 || wantDistanceMetres-got > 0.1 {
		t.Fatalf("shortest distance = %.1f m, want %.1f m", got, wantDistanceMetres)
	}
}

func TestNextPathStatesKeepsTheCheapestStreetWay(t *testing.T) {
	cheapStart := meterPosition(0, 0)
	expensiveStart := meterPosition(0, 20)
	sharedNode := meterPosition(100, 0)
	end := meterPosition(200, 0)
	service := NewService([]street.Street{
		{Path: []geo.Position{cheapStart, sharedNode, end}, IsForward: true},
		{Path: []geo.Position{expensiveStart, sharedNode}, IsForward: true},
	})
	cheapSource := candidate{segment: mo.Some(0), position: project(cheapStart)}
	expensiveSource := candidate{segment: mo.Some(2), position: project(expensiveStart)}
	target := candidate{segment: mo.Some(1), position: project(sharedNode)}
	previousStates := []pathState{
		{candidate: cheapSource, path: []point{project(cheapStart)}},
		{candidate: expensiveSource, path: []point{project(expensiveStart)}},
	}
	straightDistanceMetres := 100.0
	states := service.nextPathStates(previousStates, []candidate{target}, straightDistanceMetres)
	wantStart := project(cheapStart)
	if got := states[0].path[0]; distanceMetres(got, wantStart) > 0.1 {
		t.Fatalf("selected path starts %.1f m from the cheaper way, want at most 0.1 m", distanceMetres(got, wantStart))
	}
}

func TestNextPathStatesPenalizesDistanceFromStops(t *testing.T) {
	start := meterPosition(0, 0)
	nearStart := meterPosition(0, 50)
	nearEnd := meterPosition(100, 50)
	end := meterPosition(100, 0)
	farStart := meterPosition(0, 55)
	farEnd := meterPosition(100, 55)
	service := NewService([]street.Street{
		{Path: []geo.Position{start, nearStart, nearEnd, end}, IsForward: true},
		{Path: []geo.Position{farStart, farEnd}, IsForward: true},
	})
	nearSource := candidate{segment: mo.Some(0), position: project(start)}
	farSource := candidate{segment: mo.Some(3), position: project(farStart)}
	nearTarget := candidate{segment: mo.Some(2), fraction: 1, position: project(end)}
	farTarget := candidate{segment: mo.Some(3), fraction: 1, position: project(farEnd), distanceMetres: 55}
	previousStates := []pathState{
		{candidate: nearSource, path: []point{project(start)}},
		{candidate: farSource, path: []point{project(farStart)}},
	}
	straightDistanceMetres := 100.0
	states := service.nextPathStates(previousStates, []candidate{nearTarget, farTarget}, straightDistanceMetres)
	if got := bestState(states).candidate.segment; got != mo.Some(2) {
		t.Fatalf("selected target segment = %v, want the nearer street on segment 2", got)
	}
}

func TestPathStaysStraightWhenStreetExceedsSearchLimit(t *testing.T) {
	start := meterPosition(0, 0)
	farTurn := meterPosition(0, 3000)
	farEnd := meterPosition(1000, 3000)
	end := meterPosition(1000, 0)
	service := NewService([]street.Street{{
		Path:      []geo.Position{start, farTurn, farEnd, end},
		IsForward: true,
	}})

	assertPath(t, service.Path([]geo.Position{start, end}), []geo.Position{start, end})
}

func TestPathTakesNecessaryDetourWithinSearchAllowance(t *testing.T) {
	start := meterPosition(0, 0)
	firstTurn := meterPosition(0, 1250)
	secondTurn := meterPosition(100, 1250)
	end := meterPosition(100, 0)
	service := NewService([]street.Street{{
		Path:      []geo.Position{start, firstTurn, secondTurn, end},
		IsForward: true,
	}})

	assertPath(t, service.Path([]geo.Position{start, end}), []geo.Position{start, firstTurn, secondTurn, end})
}

func TestPathSimplifiesBendsByOneMetreThreshold(t *testing.T) {
	start := meterPosition(0, 0)
	smallBend := meterPosition(25, 0.5)
	largeBend := meterPosition(50, 2)
	secondSmallBend := meterPosition(75, 0.5)
	end := meterPosition(100, 0)
	service := NewService([]street.Street{{
		Path:      []geo.Position{start, smallBend, largeBend, secondSmallBend, end},
		IsForward: true,
	}})

	assertPath(t, service.Path([]geo.Position{start, end}), []geo.Position{start, largeBend, end})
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

func nodeIDAt(service *Service, position geo.Position) int {
	projectedPosition := project(position)
	for nodeIndex, current := range service.nodes {
		if current.position == projectedPosition {
			return nodeIndex
		}
	}
	return -1
}
