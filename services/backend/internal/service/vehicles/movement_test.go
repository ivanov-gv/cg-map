package vehicles

import (
	"encoding/json"
	"math"
	"testing"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/route"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/geomath"
	"github.com/samber/mo"
)

func position(longitude, latitude float64) geo.Position {
	return geo.Position{Longitude: longitude, Latitude: latitude}
}

var (
	straightRouteVariants   = []route.Variant{{Line: "1", EntityID: "v1", Path: []geo.Position{position(19, 42), position(19.001, 42)}}}
	cornerRouteVariants     = []route.Variant{{Line: "1", EntityID: "v1", Path: []geo.Position{position(19, 42), position(19.001, 42), position(19.001, 42.001)}}}
	longCornerRouteVariants = []route.Variant{{Line: "1", EntityID: "v1", Path: []geo.Position{position(19, 42), position(19.003, 42), position(19.003, 42.001)}}}
	twoVariantRouteVariants = []route.Variant{
		{Line: "1", EntityID: "v1", Path: []geo.Position{position(19, 42), position(19.001, 42)}},
		{Line: "1", EntityID: "v2", Path: []geo.Position{position(19, 42), position(19, 42.001)}},
	}
	nearbyVariantsRouteVariants = []route.Variant{
		{Line: "1", EntityID: "v1", Path: []geo.Position{position(19, 42), position(19.001, 42)}},
		{Line: "1", EntityID: "v2", Path: []geo.Position{position(19, 42.000072), position(19.001, 42.000072)}},
	}
)

type movementTestCase struct {
	name     string
	variants []route.Variant
	steps    []movementStep
}

type movementStep struct {
	after                              time.Duration
	vehicle                            Vehicle
	wantPositionCount                  int
	lastPositionToleranceMetres        float64
	wantLastDirection                  mo.Option[float64]
	checkLastDirection                 bool
	expectFirstPositionEqualsLastGiven bool
}

const movementPositionToleranceMetres = 10.0

func TestMovementRoutes(t *testing.T) {
	runMovementTestCases(t, []movementTestCase{
		{name: "follows corner and turns direction there", variants: cornerRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("1", 19, 42), wantPositionCount: 1, checkLastDirection: true},
			{after: 13 * time.Second, vehicle: vehicleAt("1", 19.0005, 42), wantPositionCount: 14, wantLastDirection: knownDirection(90), checkLastDirection: true, expectFirstPositionEqualsLastGiven: true},
			{after: 26 * time.Second, vehicle: vehicleAt("1", 19.001, 42.0005), wantPositionCount: 14, wantLastDirection: knownDirection(0), checkLastDirection: true, expectFirstPositionEqualsLastGiven: true},
		}},
		{name: "off route straight line with exact reported end", variants: straightRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("1", 19, 42), wantPositionCount: 1},
			{after: 13 * time.Second, vehicle: vehicleAt("1", 19.0015, 42), wantPositionCount: 14, lastPositionToleranceMetres: 0.01, wantLastDirection: knownDirection(90), checkLastDirection: true, expectFirstPositionEqualsLastGiven: true},
		}},
		{name: "unknown line straight line", variants: straightRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("unknown", 19, 42), wantPositionCount: 1},
			{after: 13 * time.Second, vehicle: vehicleAt("unknown", 19.001, 42), wantPositionCount: 14, wantLastDirection: knownDirection(90), checkLastDirection: true, expectFirstPositionEqualsLastGiven: true},
		}},
		{name: "route variant change continues correctly", variants: twoVariantRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("1", 19, 42), wantPositionCount: 1},
			{after: 13 * time.Second, vehicle: vehicleAt("1", 19.0005, 42), wantPositionCount: 14, expectFirstPositionEqualsLastGiven: true},
			{after: 26 * time.Second, vehicle: vehicleAt("1", 19, 42.0005), wantPositionCount: 14, expectFirstPositionEqualsLastGiven: true},
		}},
		{name: "two variants 8m apart - end stays within 10m", variants: nearbyVariantsRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("1", 19, 42.000036), wantPositionCount: 1},
			{after: 13 * time.Second, vehicle: vehicleAt("1", 19.0005, 42.000036), wantPositionCount: 14, expectFirstPositionEqualsLastGiven: true},
			{after: 26 * time.Second, vehicle: vehicleAt("1", 19.0008, 42.000108), wantPositionCount: 14, expectFirstPositionEqualsLastGiven: true},
		}},
		{name: "corner point itself lies on the way", variants: cornerRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("1", 19, 42), wantPositionCount: 1},
			{after: 13 * time.Second, vehicle: vehicleAt("1", 19.001, 42), wantPositionCount: 14, expectFirstPositionEqualsLastGiven: true},
		}},
	})
}

func TestMovementDirections(t *testing.T) {
	runMovementTestCases(t, []movementTestCase{
		{name: "standing bus keeps direction", variants: straightRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("1", 19, 42), wantPositionCount: 1, checkLastDirection: true},
			{after: 13 * time.Second, vehicle: vehicleAt("1", 19.0005, 42), wantPositionCount: 14, wantLastDirection: knownDirection(90), checkLastDirection: true, expectFirstPositionEqualsLastGiven: true},
			{after: 26 * time.Second, vehicle: vehicleAt("1", 19.0005001, 42), wantPositionCount: 14, wantLastDirection: knownDirection(90), checkLastDirection: true, expectFirstPositionEqualsLastGiven: true},
		}},
		{name: "first sight has one position and nil direction", variants: straightRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("1", 19, 42), wantPositionCount: 1, checkLastDirection: true},
		}},
		{name: "10m first move keeps direction unknown", variants: straightRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("1", 19, 42), wantPositionCount: 1, checkLastDirection: true},
			{after: 13 * time.Second, vehicle: vehicleAt("1", 19.0001, 42), wantPositionCount: 14, checkLastDirection: true, expectFirstPositionEqualsLastGiven: true},
		}},
		{name: "slow bus gets a direction once 20m from its anchor", variants: straightRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("1", 19, 42), wantPositionCount: 1},
			{after: 13 * time.Second, vehicle: vehicleAt("1", 19.0001, 42), wantPositionCount: 14, checkLastDirection: true, expectFirstPositionEqualsLastGiven: true},
			{after: 26 * time.Second, vehicle: vehicleAt("1", 19.0003, 42), wantPositionCount: 14, wantLastDirection: knownDirection(90), checkLastDirection: true, expectFirstPositionEqualsLastGiven: true},
		}},
		{name: "10m move keeps known direction", variants: straightRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("1", 19, 42), wantPositionCount: 1},
			{after: 13 * time.Second, vehicle: vehicleAt("1", 19.0003, 42), wantPositionCount: 14, wantLastDirection: knownDirection(90), checkLastDirection: true, expectFirstPositionEqualsLastGiven: true},
			{after: 26 * time.Second, vehicle: vehicleAt("1", 19.0004, 42), wantPositionCount: 14, wantLastDirection: knownDirection(90), checkLastDirection: true, expectFirstPositionEqualsLastGiven: true},
		}},
	})
}

func TestMovementContinuity(t *testing.T) {
	runMovementTestCases(t, []movementTestCase{
		{name: "position count for reports 13.4s and 13s apart", variants: straightRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("unknown", 19, 42), wantPositionCount: 1},
			{after: 13400 * time.Millisecond, vehicle: vehicleAt("unknown", 19.0015, 42), wantPositionCount: 15},
			{after: 26400 * time.Millisecond, vehicle: vehicleAt("unknown", 19.0015, 42), wantPositionCount: 14},
		}},
		{name: "next update starts exactly where last ended", variants: cornerRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("1", 19, 42), wantPositionCount: 1},
			{after: 13 * time.Second, vehicle: vehicleAt("1", 19.0005, 42), wantPositionCount: 14, expectFirstPositionEqualsLastGiven: true},
			{after: 26 * time.Second, vehicle: vehicleAt("1", 19.001, 42), wantPositionCount: 14, expectFirstPositionEqualsLastGiven: true},
		}},
		{name: "after gap one position", variants: straightRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("1", 19, 42), wantPositionCount: 1},
			{after: 13 * time.Second, vehicle: vehicleAt("1", 19.0005, 42), wantPositionCount: 14, expectFirstPositionEqualsLastGiven: true},
			{after: 90 * time.Second, vehicle: vehicleAt("1", 19.001, 42), wantPositionCount: 1},
		}},
	})
}

func TestMovementContinuesUnplayedPath(t *testing.T) {
	startTime := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	startPosition := geo.Position{Longitude: 19, Latitude: 42}
	tracker := NewMovementTracker(routes.NewNetwork(straightRouteVariants), MovementState{})
	tracker.Update([]Vehicle{vehicleAt("unknown", startPosition.Longitude, startPosition.Latitude)}, startTime)

	secondPosition := geomath.Move(startPosition, 260, 0)
	secondMovement := tracker.Update(
		[]Vehicle{vehicleAt("unknown", secondPosition.Longitude, secondPosition.Latitude)},
		startTime.Add(26*time.Second),
	)
	thirdPosition := geomath.Move(startPosition, 390, 0)
	thirdMovement := tracker.Update(
		[]Vehicle{vehicleAt("unknown", thirdPosition.Longitude, thirdPosition.Latitude)},
		startTime.Add(39*time.Second),
	)
	positions := thirdMovement.Vehicles[0].Positions
	positionAfterThirteenSeconds := secondMovement.Vehicles[0].Positions[13].Position
	if distanceMetres := geomath.DistanceMetres(positions[0].Position, positionAfterThirteenSeconds); distanceMetres > 0.01 {
		t.Fatalf("third report starts %.3fm from the second way at 13s", distanceMetres)
	}
	if distanceMetres := geomath.DistanceMetres(positions[len(positions)-1].Position, thirdPosition); distanceMetres > 0.01 {
		t.Fatalf("third report ends %.3fm from the new place", distanceMetres)
	}
}

func TestMovementInterpolatesDrawnPositionBetweenSeconds(t *testing.T) {
	startTime := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	startPosition := geo.Position{Longitude: 19, Latitude: 42}
	tracker := NewMovementTracker(routes.NewNetwork(straightRouteVariants), MovementState{})
	tracker.Update([]Vehicle{vehicleAt("unknown", startPosition.Longitude, startPosition.Latitude)}, startTime)

	secondPosition := geomath.Move(startPosition, 260, 0)
	secondMovement := tracker.Update(
		[]Vehicle{vehicleAt("unknown", secondPosition.Longitude, secondPosition.Latitude)},
		startTime.Add(26*time.Second),
	)
	thirdPosition := geomath.Move(startPosition, 394, 0)
	thirdMovement := tracker.Update(
		[]Vehicle{vehicleAt("unknown", thirdPosition.Longitude, thirdPosition.Latitude)},
		startTime.Add(39400*time.Millisecond),
	)
	positions := secondMovement.Vehicles[0].Positions
	eastMetres, northMetres := geomath.OffsetMetres(positions[13].Position, positions[14].Position)
	wantPosition := geomath.Move(positions[13].Position, eastMetres*0.4, northMetres*0.4)
	if distanceMetres := geomath.DistanceMetres(thirdMovement.Vehicles[0].Positions[0].Position, wantPosition); distanceMetres > 0.01 {
		t.Fatalf("fractional drawn position is %.3fm from want", distanceMetres)
	}
}

func TestMovementRestKeepsCornerDirections(t *testing.T) {
	startTime := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	tracker := NewMovementTracker(routes.NewNetwork(longCornerRouteVariants), MovementState{})
	tracker.Update([]Vehicle{vehicleAt("1", 19, 42)}, startTime)
	previous := tracker.Update([]Vehicle{vehicleAt("1", 19.003, 42.001)}, startTime.Add(26*time.Second))
	continued := tracker.Update([]Vehicle{vehicleAt("1", 19.003, 42.001)}, startTime.Add(39*time.Second))
	previousPositions := previous.Vehicles[0].Positions
	continuedPositions := continued.Vehicles[0].Positions
	if len(continuedPositions) != 14 {
		t.Fatalf("continued positions = %d, want 14", len(continuedPositions))
	}
	for index, continuedPosition := range continuedPositions {
		previousPosition := previousPositions[index+13]
		continuedDirection, hasContinuedDirection := continuedPosition.DirectionDegrees.Get()
		previousDirection, hasPreviousDirection := previousPosition.DirectionDegrees.Get()
		if hasContinuedDirection != hasPreviousDirection {
			t.Fatalf("position %d direction = %v, want retained %v", index, continuedPosition.DirectionDegrees, previousPosition.DirectionDegrees)
		}
		if hasContinuedDirection && continuedDirection != previousDirection {
			t.Fatalf("position %d direction = %v, want retained %v", index, continuedDirection, previousDirection)
		}
	}
	firstRestDirection, hasFirstRestDirection := continuedPositions[0].DirectionDegrees.Get()
	if !hasFirstRestDirection || firstRestDirection != 90 {
		t.Fatalf("first rest direction = %v, want east (90)", continuedPositions[0].DirectionDegrees)
	}
	directionBeforeCorner, hasDirectionBeforeCorner := continuedPositions[4].DirectionDegrees.Get()
	if !hasDirectionBeforeCorner || directionBeforeCorner != 90 {
		t.Fatalf("direction before the corner = %v, want east (90)", continuedPositions[4].DirectionDegrees)
	}
	directionAfterCorner, hasDirectionAfterCorner := continuedPositions[5].DirectionDegrees.Get()
	if !hasDirectionAfterCorner || directionAfterCorner != 0 {
		t.Fatalf("direction after the corner = %v, want north (0)", continuedPositions[5].DirectionDegrees)
	}
}

func TestMovementStoppedBusPlaysOutRest(t *testing.T) {
	startTime := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	startPosition := geo.Position{Longitude: 19, Latitude: 42}
	tracker := NewMovementTracker(routes.NewNetwork(straightRouteVariants), MovementState{})
	vehicle := vehicleAt("unknown", startPosition.Longitude, startPosition.Latitude)
	tracker.Update([]Vehicle{vehicle}, startTime)
	stoppedPosition := geomath.Move(startPosition, 260, 0)
	stoppedVehicle := vehicleAt("unknown", stoppedPosition.Longitude, stoppedPosition.Latitude)
	previous := tracker.Update([]Vehicle{stoppedVehicle}, startTime.Add(26*time.Second))
	whileRestRemains := tracker.Update([]Vehicle{stoppedVehicle}, startTime.Add(39*time.Second))
	if len(whileRestRemains.Vehicles[0].Positions) != 14 {
		t.Fatalf("stopped bus positions while rest remains = %d, want 14", len(whileRestRemains.Vehicles[0].Positions))
	}
	positionAfterThirteenSeconds := previous.Vehicles[0].Positions[13].Position
	if distanceMetres := geomath.DistanceMetres(whileRestRemains.Vehicles[0].Positions[0].Position, positionAfterThirteenSeconds); distanceMetres > 0.01 {
		t.Fatalf("stopped bus starts %.3fm from its remaining path", distanceMetres)
	}

	standing := tracker.Update([]Vehicle{stoppedVehicle}, startTime.Add(52*time.Second)).Vehicles[0].Positions
	if len(standing) != 1 {
		t.Fatalf("standing bus with no rest has %d positions, want 1", len(standing))
	}
	standingDirection, hasStandingDirection := standing[0].DirectionDegrees.Get()
	if !hasStandingDirection || standingDirection != 90 {
		t.Fatalf("standing direction = %v, want last direction east (90)", standing[0].DirectionDegrees)
	}
}

func TestMovementState(t *testing.T) {
	runMovementTestCases(t, []movementTestCase{
		{name: "bus missing from report is not given out", variants: straightRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("1", 19, 42), wantPositionCount: 1},
			{after: 13 * time.Second, vehicle: vehicleAt("1", 19.0005, 42), wantPositionCount: 14, expectFirstPositionEqualsLastGiven: true},
			{after: 26 * time.Second, vehicle: vehicleAt("2", 19, 42), wantPositionCount: 1},
		}},
	})
}

func TestMovementStateRetainsMissingBuses(t *testing.T) {
	assertMovementStateRetainsMissingBuses(t)
}

func TestMovementTrackerReturnsRememberedBusAcrossJSONRoundTrip(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	tracker := NewMovementTracker(routes.NewNetwork(straightRouteVariants), MovementState{})
	firstPosition := vehicleAt("1", 19, 42)
	firstMovement := tracker.Update([]Vehicle{firstPosition}, start)
	busID := firstMovement.Vehicles[0].ID

	movedPosition := vehicleAt("1", 19.0005, 42)
	moving := tracker.Update([]Vehicle{movedPosition}, start.Add(13*time.Second))
	lastDirection, hasLastDirection := moving.Vehicles[0].Positions[len(moving.Vehicles[0].Positions)-1].DirectionDegrees.Get()
	if !hasLastDirection {
		t.Fatal("moving bus has no direction")
	}
	for _, elapsed := range []time.Duration{26, 39} {
		movement := tracker.Update(nil, start.Add(elapsed*time.Second))
		if len(movement.Vehicles) != 0 {
			t.Fatalf("missing report at %s returned %v", elapsed*time.Second, movement.Vehicles)
		}
	}
	if len(tracker.State().BusMovements) != 1 {
		t.Fatalf("movement state while missing = %+v, want remembered bus", tracker.State().BusMovements)
	}

	raw, err := json.Marshal(tracker.State())
	if err != nil {
		t.Fatal(err)
	}
	var restoredState MovementState
	if err := json.Unmarshal(raw, &restoredState); err != nil {
		t.Fatal(err)
	}
	returned := NewMovementTracker(routes.NewNetwork(straightRouteVariants), restoredState).Update(
		[]Vehicle{movedPosition}, start.Add(52*time.Second),
	)
	if len(returned.Vehicles) != 1 || returned.Vehicles[0].ID != busID {
		t.Fatalf("returned vehicle = %v, want remembered id %s", returned.Vehicles, busID)
	}
	positions := returned.Vehicles[0].Positions
	if len(positions) != 1 {
		t.Fatalf("returned positions = %v, want one new position", positions)
	}
	returnedDirection, hasReturnedDirection := positions[0].DirectionDegrees.Get()
	if !hasReturnedDirection || math.Abs(returnedDirection-lastDirection) > 0.1 {
		t.Fatalf("returned direction = %v, want previous direction %v", positions[0].DirectionDegrees, lastDirection)
	}
}

func TestMovementTrackerForgetsExpiredBusState(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	tracker := NewMovementTracker(routes.NewNetwork(straightRouteVariants), MovementState{})
	vehicle := vehicleAt("1", 19, 42)
	firstMovement := tracker.Update([]Vehicle{vehicle}, start)
	oldID := firstMovement.Vehicles[0].ID

	for _, elapsed := range []time.Duration{13, 26, 39, 52, 60} {
		movement := tracker.Update(nil, start.Add(elapsed*time.Second))
		if len(movement.Vehicles) != 0 {
			t.Fatalf("empty report at %s returned %v", elapsed*time.Second, movement.Vehicles)
		}
	}
	if _, found := tracker.State().BusMovements[oldID]; !found {
		t.Fatalf("bus %q expired at 60 seconds", oldID)
	}

	returned := tracker.Update([]Vehicle{vehicle}, start.Add(61*time.Second))
	if len(returned.Vehicles) != 1 || returned.Vehicles[0].ID == oldID {
		t.Fatalf("return after 61 seconds = %v, want a new id", returned.Vehicles)
	}
	state := tracker.State()
	if len(state.BusMovements) != 1 {
		t.Fatalf("movement state after expiry = %+v, want only the present bus", state.BusMovements)
	}
	if _, found := state.BusMovements[oldID]; found {
		t.Fatalf("expired bus %q remains in movement state", oldID)
	}
}

func TestMovementFirstSightBesideRoute(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	network := routes.NewNetwork(straightRouteVariants)
	tracker := NewMovementTracker(network, MovementState{})
	initialVehicle := vehicleAt("other", 19, 42)
	initialMovement := tracker.Update([]Vehicle{initialVehicle}, start)
	if len(initialMovement.Vehicles) != 1 {
		t.Fatalf("initial: want one vehicle, got %d", len(initialMovement.Vehicles))
	}
	validateStep(t, 0, movementStep{vehicle: initialVehicle, wantPositionCount: 1}, initialMovement.Vehicles[0], geo.Position{})
	reported := vehicleAt("1", 19.0005, 42.000072)
	movement := tracker.Update([]Vehicle{reported}, start.Add(13*time.Second))
	if len(movement.Vehicles) != 1 {
		t.Fatalf("want one vehicle, got %d", len(movement.Vehicles))
	}
	got := movement.Vehicles[0]
	validateStep(t, 1, movementStep{vehicle: reported, wantPositionCount: 1}, got, geo.Position{})
	placed, found := network.Place("1", reported.position())
	_, hasDirection := got.Positions[0].DirectionDegrees.Get()
	if !found || got.Positions[0].Position != placed || hasDirection {
		t.Fatalf("first sight = %+v, want one placed position %v with no direction", got.Positions[0], placed)
	}
}

func TestMovementJoinUsesRouteDirection(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	network := routes.NewNetwork(straightRouteVariants)
	previousPosition := position(19.0002, 42.000072)
	previousDirection := 180.0
	state := MovementState{
		TrackerState: TrackerState{
			PreviousVehicles:  []TrackedVehicleState{{ID: "bus-1", Route: "1", MovementAnchor: previousPosition, LastSeenAt: start, Direction: knownDirection(previousDirection)}},
			PreviousCheckedAt: start,
			NextID:            1,
		},
		BusMovements: map[string]BusMovementState{
			"bus-1": {LastReportedPosition: previousPosition, Positions: []MovingPosition{{Position: previousPosition, DirectionDegrees: knownDirection(previousDirection)}}},
		},
	}
	reported := vehicleAt("1", 19.0008, 42)
	movement := NewMovementTracker(network, state).Update([]Vehicle{reported}, start.Add(13*time.Second))
	if len(movement.Vehicles) != 1 {
		t.Fatalf("want one vehicle, got %d", len(movement.Vehicles))
	}
	got := movement.Vehicles[0]
	validateStep(t, 0, movementStep{vehicle: reported, wantPositionCount: 14, expectFirstPositionEqualsLastGiven: true}, got, previousPosition)
	firstDirection, hasFirstDirection := got.Positions[0].DirectionDegrees.Get()
	if !hasFirstDirection {
		t.Fatal("joining piece has no direction, want route direction 90")
	}
	if math.Abs(firstDirection-90) > 0.1 {
		t.Fatalf("joining piece direction = %.1f, want route direction 90", firstDirection)
	}
}

func TestMovementStateJSONRoundTrip(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	network := routes.NewNetwork(cornerRouteVariants)
	tracker := NewMovementTracker(network, MovementState{})
	tracker.Update([]Vehicle{vehicleAt("1", 19, 42)}, start)
	previous := tracker.Update([]Vehicle{vehicleAt("1", 19.001, 42.001)}, start.Add(26*time.Second))
	previousPositions := previous.Vehicles[0].Positions
	raw, err := json.Marshal(tracker.State())
	if err != nil {
		t.Fatal(err)
	}
	var restoredState MovementState
	if err := json.Unmarshal(raw, &restoredState); err != nil {
		t.Fatal(err)
	}
	movement := NewMovementTracker(network, restoredState).Update([]Vehicle{vehicleAt("1", 19.001, 42.001)}, start.Add(39*time.Second))
	if len(movement.Vehicles) != 1 {
		t.Fatalf("restored: want one vehicle, got %d", len(movement.Vehicles))
	}
	got := movement.Vehicles[0]
	if len(got.Positions) != 14 {
		t.Fatalf("restored positions = %d, want 14", len(got.Positions))
	}
	if distanceMetres := geomath.DistanceMetres(got.Positions[0].Position, previousPositions[13].Position); distanceMetres > 0.01 {
		t.Fatalf("restored first position is %.3fm from position at 13s", distanceMetres)
	}
	for index, movingPosition := range got.Positions {
		direction, isKnown := movingPosition.DirectionDegrees.Get()
		if !isKnown || math.Abs(direction) > 0.1 {
			t.Fatalf("restored position %d direction = %v, want north", index, movingPosition.DirectionDegrees)
		}
	}
}

func runMovementTestCases(t *testing.T, testCases []movementTestCase) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			runMovementTestCase(t, start, testCase)
		})
	}
}

func runMovementTestCase(t *testing.T, start time.Time, testCase movementTestCase) *MovementTracker {
	tracker := NewMovementTracker(routes.NewNetwork(testCase.variants), MovementState{})
	var lastGivenOut geo.Position
	for stepIndex, step := range testCase.steps {
		movement := tracker.Update([]Vehicle{step.vehicle}, start.Add(step.after))
		if len(movement.Vehicles) != 1 {
			t.Fatalf("step %d: want one vehicle, got %d", stepIndex, len(movement.Vehicles))
		}
		movingVehicle := movement.Vehicles[0]
		validateStep(t, stepIndex, step, movingVehicle, lastGivenOut)
		lastGivenOut = movingVehicle.Positions[len(movingVehicle.Positions)-1].Position
	}
	return tracker
}

func validateStep(t *testing.T, stepIndex int, step movementStep, movingVehicle MovingVehicle, lastGivenOut geo.Position) {
	t.Helper()
	if len(movingVehicle.Positions) != step.wantPositionCount {
		t.Fatalf("step %d: want %d positions, got %d", stepIndex, step.wantPositionCount, len(movingVehicle.Positions))
	}
	if step.expectFirstPositionEqualsLastGiven && movingVehicle.Positions[0].Position != lastGivenOut {
		t.Fatalf("step %d: first position %v != last given out %v", stepIndex, movingVehicle.Positions[0].Position, lastGivenOut)
	}
	lastPosition := movingVehicle.Positions[len(movingVehicle.Positions)-1].Position
	distanceFromReport := geomath.DistanceMetres(lastPosition, step.vehicle.position())
	lastPositionToleranceMetres := step.lastPositionToleranceMetres
	if lastPositionToleranceMetres == 0 {
		lastPositionToleranceMetres = movementPositionToleranceMetres
	}
	if distanceFromReport > lastPositionToleranceMetres {
		t.Fatalf("step %d: last position is %.2fm from reported position, want at most %.2fm", stepIndex, distanceFromReport, lastPositionToleranceMetres)
	}
	if !step.checkLastDirection {
		return
	}
	gotDirection, hasDirection := movingVehicle.Positions[len(movingVehicle.Positions)-1].DirectionDegrees.Get()
	wantDirection, hasWantDirection := step.wantLastDirection.Get()
	if hasDirection != hasWantDirection {
		t.Fatalf("step %d: last direction = %v, want %v", stepIndex, gotDirection, step.wantLastDirection)
	}
	if hasWantDirection && math.Abs(gotDirection-wantDirection) > 0.1 {
		t.Fatalf("step %d: last direction = %v, want %v", stepIndex, gotDirection, wantDirection)
	}
}

func assertMovementStateRetainsMissingBuses(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	tracker := NewMovementTracker(routes.NewNetwork(straightRouteVariants), MovementState{BusMovements: map[string]BusMovementState{}})
	firstVehicles := []Vehicle{vehicleAt("1", 19, 42), vehicleAt("2", 19, 42)}
	firstMovement := tracker.Update(firstVehicles, start)
	if len(firstMovement.Vehicles) != len(firstVehicles) {
		t.Fatalf("want %d vehicles, got %d", len(firstVehicles), len(firstMovement.Vehicles))
	}
	for index, vehicle := range firstVehicles {
		validateStep(t, index, movementStep{vehicle: vehicle, wantPositionCount: 1}, firstMovement.Vehicles[index], geo.Position{})
	}
	leftID := firstMovement.Vehicles[0].ID
	remainingID := firstMovement.Vehicles[1].ID
	remainingVehicle := vehicleAt("2", 19.0005, 42)
	remainingMovement := tracker.Update([]Vehicle{remainingVehicle}, start.Add(13*time.Second))
	if len(remainingMovement.Vehicles) != 1 || remainingMovement.Vehicles[0].ID != remainingID {
		t.Fatalf("remaining vehicles = %v, want only id %s", remainingMovement.Vehicles, remainingID)
	}
	buses := tracker.State().BusMovements
	if len(buses) != 2 {
		t.Fatalf("want two remembered buses in state, got %d", len(buses))
	}
	if _, found := buses[leftID]; !found {
		t.Fatalf("missing bus %q was not retained", leftID)
	}
	if _, found := buses[remainingID]; !found {
		t.Fatalf("bus %q missing from state", remainingID)
	}
}

func knownDirection(degrees float64) mo.Option[float64] {
	return mo.Some(degrees)
}
