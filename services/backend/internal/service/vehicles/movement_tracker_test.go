package vehicles

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/route"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	liveStorage "github.com/ivanov-gv/cg-map/services/backend/internal/storage/livestate"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/geomath"
	"github.com/samber/lo"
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
		{name: "standing vehicle keeps direction", variants: straightRouteVariants, steps: []movementStep{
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
		{name: "slow vehicle gets a direction once 20m from its anchor", variants: straightRouteVariants, steps: []movementStep{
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

func TestMovementStartsAtAndTrustedUntil(t *testing.T) {
	checkedAt := time.Date(2026, 11, 1, 12, 3, 4, 0, time.UTC)
	movementTracker := NewMovementTracker(routes.NewNetwork(straightRouteVariants), movement.State{})
	got := movementTracker.Update([]Vehicle{vehicleAt("1", 19, 42)}, checkedAt)
	if !got.StartsAt.Equal(checkedAt) {
		t.Fatalf("StartsAt = %v, want %v", got.StartsAt, checkedAt)
	}
	wantTrustedUntil := checkedAt.Add(60 * time.Second)
	if !got.TrustedUntil.Equal(wantTrustedUntil) {
		t.Fatalf("TrustedUntil = %v, want %v", got.TrustedUntil, wantTrustedUntil)
	}
}

func TestMovementContinuesUnplayedPath(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	startPosition := geo.Position{Longitude: 19, Latitude: 42}
	movementTracker := NewMovementTracker(routes.NewNetwork(straightRouteVariants), movement.State{})
	movementTracker.Update([]Vehicle{vehicleAt("unknown", startPosition.Longitude, startPosition.Latitude)}, start)

	secondPosition := geomath.Move(startPosition, 260, 0)
	secondMovement := movementTracker.Update(
		[]Vehicle{vehicleAt("unknown", secondPosition.Longitude, secondPosition.Latitude)},
		start.Add(26*time.Second),
	)
	thirdPosition := geomath.Move(startPosition, 390, 0)
	thirdMovement := movementTracker.Update(
		[]Vehicle{vehicleAt("unknown", thirdPosition.Longitude, thirdPosition.Latitude)},
		start.Add(39*time.Second),
	)
	secondVehicle, _ := lo.First(secondMovement.Vehicles)
	thirdVehicle, _ := lo.First(thirdMovement.Vehicles)
	positions := thirdVehicle.Positions
	firstThirdPosition, _ := lo.First(positions)
	lastThirdPosition, _ := lo.Last(positions)
	positionAfterThirteenSeconds := secondVehicle.Positions[13].Position
	if distanceMetres := geomath.DistanceMetres(firstThirdPosition.Position, positionAfterThirteenSeconds); distanceMetres > 0.01 {
		t.Fatalf("third report starts %.3fm from the second way at 13s", distanceMetres)
	}
	if distanceMetres := geomath.DistanceMetres(lastThirdPosition.Position, thirdPosition); distanceMetres > 0.01 {
		t.Fatalf("third report ends %.3fm from the new place", distanceMetres)
	}
}

func TestMovementInterpolatesDrawnPositionBetweenSeconds(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	startPosition := geo.Position{Longitude: 19, Latitude: 42}
	movementTracker := NewMovementTracker(routes.NewNetwork(straightRouteVariants), movement.State{})
	movementTracker.Update([]Vehicle{vehicleAt("unknown", startPosition.Longitude, startPosition.Latitude)}, start)

	secondPosition := geomath.Move(startPosition, 260, 0)
	secondMovement := movementTracker.Update(
		[]Vehicle{vehicleAt("unknown", secondPosition.Longitude, secondPosition.Latitude)},
		start.Add(26*time.Second),
	)
	thirdPosition := geomath.Move(startPosition, 394, 0)
	thirdMovement := movementTracker.Update(
		[]Vehicle{vehicleAt("unknown", thirdPosition.Longitude, thirdPosition.Latitude)},
		start.Add(39400*time.Millisecond),
	)
	secondVehicle, _ := lo.First(secondMovement.Vehicles)
	thirdVehicle, _ := lo.First(thirdMovement.Vehicles)
	firstThirdPosition, _ := lo.First(thirdVehicle.Positions)
	positions := secondVehicle.Positions
	eastMetres, northMetres := geomath.OffsetMetres(positions[13].Position, positions[14].Position)
	wantPosition := geomath.Move(positions[13].Position, eastMetres*0.4, northMetres*0.4)
	if distanceMetres := geomath.DistanceMetres(firstThirdPosition.Position, wantPosition); distanceMetres > 0.01 {
		t.Fatalf("fractional drawn position is %.3fm from want", distanceMetres)
	}
}

func TestMovementRestKeepsCornerDirections(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	movementTracker := NewMovementTracker(routes.NewNetwork(longCornerRouteVariants), movement.State{})
	movementTracker.Update([]Vehicle{vehicleAt("1", 19, 42)}, start)
	previous := movementTracker.Update([]Vehicle{vehicleAt("1", 19.003, 42.001)}, start.Add(26*time.Second))
	continued := movementTracker.Update([]Vehicle{vehicleAt("1", 19.003, 42.001)}, start.Add(39*time.Second))
	previousVehicle, _ := lo.First(previous.Vehicles)
	continuedVehicle, _ := lo.First(continued.Vehicles)
	previousPositions := previousVehicle.Positions
	continuedPositions := continuedVehicle.Positions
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
	firstContinued, _ := lo.First(continuedPositions)
	firstRestDirection, hasFirstRestDirection := firstContinued.DirectionDegrees.Get()
	if !hasFirstRestDirection || firstRestDirection != 90 {
		t.Fatalf("first rest direction = %v, want east (90)", firstContinued.DirectionDegrees)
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

func TestMovementStoppedVehiclePlaysOutRest(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	startPosition := geo.Position{Longitude: 19, Latitude: 42}
	movementTracker := NewMovementTracker(routes.NewNetwork(straightRouteVariants), movement.State{})
	vehicle := vehicleAt("unknown", startPosition.Longitude, startPosition.Latitude)
	movementTracker.Update([]Vehicle{vehicle}, start)
	stoppedPosition := geomath.Move(startPosition, 260, 0)
	stoppedVehicle := vehicleAt("unknown", stoppedPosition.Longitude, stoppedPosition.Latitude)
	previous := movementTracker.Update([]Vehicle{stoppedVehicle}, start.Add(26*time.Second))
	whileRestRemains := movementTracker.Update([]Vehicle{stoppedVehicle}, start.Add(39*time.Second))
	previousVehicle, _ := lo.First(previous.Vehicles)
	whileRestVehicle, _ := lo.First(whileRestRemains.Vehicles)
	if len(whileRestVehicle.Positions) != 14 {
		t.Fatalf("stopped vehicle positions while rest remains = %d, want 14", len(whileRestVehicle.Positions))
	}
	positionAfterThirteenSeconds := previousVehicle.Positions[13].Position
	firstRemainingPosition, _ := lo.First(whileRestVehicle.Positions)
	if distanceMetres := geomath.DistanceMetres(firstRemainingPosition.Position, positionAfterThirteenSeconds); distanceMetres > 0.01 {
		t.Fatalf("stopped vehicle starts %.3fm from its remaining path", distanceMetres)
	}

	standingMovement := movementTracker.Update([]Vehicle{stoppedVehicle}, start.Add(52*time.Second))
	standingVehicle, _ := lo.First(standingMovement.Vehicles)
	standing := standingVehicle.Positions
	if len(standing) != 1 {
		t.Fatalf("standing vehicle with no rest has %d positions, want 1", len(standing))
	}
	firstStanding, _ := lo.First(standing)
	standingDirection, hasStandingDirection := firstStanding.DirectionDegrees.Get()
	if !hasStandingDirection || standingDirection != 90 {
		t.Fatalf("standing direction = %v, want last direction east (90)", firstStanding.DirectionDegrees)
	}
}

func TestMovementState(t *testing.T) {
	runMovementTestCases(t, []movementTestCase{
		{name: "vehicle missing from report is not given out", variants: straightRouteVariants, steps: []movementStep{
			{after: 0, vehicle: vehicleAt("1", 19, 42), wantPositionCount: 1},
			{after: 13 * time.Second, vehicle: vehicleAt("1", 19.0005, 42), wantPositionCount: 14, expectFirstPositionEqualsLastGiven: true},
			{after: 26 * time.Second, vehicle: vehicleAt("2", 19, 42), wantPositionCount: 1},
		}},
	})
}

func TestMovementStateRetainsMissingVehicles(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	movementTracker := NewMovementTracker(routes.NewNetwork(straightRouteVariants), movement.State{VehicleMovements: map[string]movement.VehicleMovementState{}})
	firstVehicles := []Vehicle{vehicleAt("1", 19, 42), vehicleAt("2", 19, 42)}
	firstMovement := movementTracker.Update(firstVehicles, start)
	if len(firstMovement.Vehicles) != len(firstVehicles) {
		t.Fatalf("want %d vehicles, got %d", len(firstVehicles), len(firstMovement.Vehicles))
	}
	for index, vehicle := range firstVehicles {
		validateStep(t, index, movementStep{vehicle: vehicle, wantPositionCount: 1}, firstMovement.Vehicles[index], geo.Position{})
	}
	leftVehicle, _ := lo.First(firstMovement.Vehicles)
	remainingTracked, _ := lo.Last(firstMovement.Vehicles)
	leftID := leftVehicle.ID
	remainingID := remainingTracked.ID
	remainingVehicle := vehicleAt("2", 19.0005, 42)
	remainingMovement := movementTracker.Update([]Vehicle{remainingVehicle}, start.Add(13*time.Second))
	onlyRemaining, _ := lo.First(remainingMovement.Vehicles)
	if len(remainingMovement.Vehicles) != 1 || onlyRemaining.ID != remainingID {
		t.Fatalf("remaining vehicles = %v, want only id %s", remainingMovement.Vehicles, remainingID)
	}
	vehicleMovements := movementTracker.State().VehicleMovements
	if len(vehicleMovements) != 2 {
		t.Fatalf("want two remembered vehicles in state, got %d", len(vehicleMovements))
	}
	if _, found := vehicleMovements[leftID]; !found {
		t.Fatalf("missing vehicle %q was not retained", leftID)
	}
	if _, found := vehicleMovements[remainingID]; !found {
		t.Fatalf("vehicle %q missing from state", remainingID)
	}
}

func TestMovementTrackerReturnsRememberedVehicleAcrossJSONRoundTrip(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	movementTracker := NewMovementTracker(routes.NewNetwork(straightRouteVariants), movement.State{})
	firstMovement := movementTracker.Update([]Vehicle{vehicleAt("1", 19, 42)}, start)
	firstMovingVehicle, _ := lo.First(firstMovement.Vehicles)
	vehicleID := firstMovingVehicle.ID

	movedPosition := vehicleAt("1", 19.0005, 42)
	moving := movementTracker.Update([]Vehicle{movedPosition}, start.Add(13*time.Second))
	movingVehicle, _ := lo.First(moving.Vehicles)
	lastMovingPosition, _ := lo.Last(movingVehicle.Positions)
	lastDirection, hasLastDirection := lastMovingPosition.DirectionDegrees.Get()
	if !hasLastDirection {
		t.Fatal("moving vehicle has no direction")
	}
	for _, elapsed := range []time.Duration{26, 39} {
		result := movementTracker.Update(nil, start.Add(elapsed*time.Second))
		if len(result.Vehicles) != 0 {
			t.Fatalf("missing report at %s returned %v", elapsed*time.Second, result.Vehicles)
		}
	}
	if len(movementTracker.State().VehicleMovements) != 1 {
		t.Fatalf("movement state while missing = %+v, want remembered vehicle", movementTracker.State().VehicleMovements)
	}

	raw, err := json.Marshal(savedRecordForMovementState(movementTracker.State()))
	if err != nil {
		t.Fatal(err)
	}
	assertSavedMovementJSONKeys(t, string(raw))
	var savedRecord liveStorage.Record
	if err := json.Unmarshal(raw, &savedRecord); err != nil {
		t.Fatal(err)
	}
	restoredState := liveStorage.FromRecord(savedRecord, 0).State.MovementState
	assertReturnedRememberedVehicle(t, restoredState, movedPosition, start.Add(52*time.Second), vehicleID, lastDirection)

	fartherNorth := vehicleAt("1", 19.0006, 42.0008)
	wantNorthDirection := roundDirection(geomath.CompassDirection(movedPosition.position(), fartherNorth.position()))
	assertReturnedRememberedVehicle(t, restoredState, fartherNorth, start.Add(52*time.Second), vehicleID, wantNorthDirection)
}

func assertSavedMovementJSONKeys(t *testing.T, encoded string) {
	t.Helper()
	for _, wantKey := range []string{`"vehicleMovements":`, `"line":`, `"position":`, `"directionDegrees":`} {
		if !strings.Contains(encoded, wantKey) {
			t.Fatalf("saved movement state JSON missing %s: %s", wantKey, encoded)
		}
	}
}

func assertReturnedRememberedVehicle(
	t *testing.T,
	restoredState movement.State,
	reported Vehicle,
	checkedAt time.Time,
	wantID string,
	wantDirection float64,
) {
	t.Helper()
	returned := NewMovementTracker(routes.NewNetwork(straightRouteVariants), restoredState).Update([]Vehicle{reported}, checkedAt)
	returnedVehicle, _ := lo.First(returned.Vehicles)
	if len(returned.Vehicles) != 1 || returnedVehicle.ID != wantID {
		t.Fatalf("returned vehicle = %v, want remembered id %s", returned.Vehicles, wantID)
	}
	if len(returnedVehicle.Positions) != 1 {
		t.Fatalf("returned positions = %v, want one new position", returnedVehicle.Positions)
	}
	firstReturnedPosition, _ := lo.First(returnedVehicle.Positions)
	returnedDirection, hasReturnedDirection := firstReturnedPosition.DirectionDegrees.Get()
	if !hasReturnedDirection || math.Abs(returnedDirection-wantDirection) > 0.1 {
		t.Fatalf("returned direction = %v, want %.1f", firstReturnedPosition.DirectionDegrees, wantDirection)
	}
}

func TestMovementTrackerForgetsExpiredVehicleState(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	movementTracker := NewMovementTracker(routes.NewNetwork(straightRouteVariants), movement.State{})
	vehicle := vehicleAt("1", 19, 42)
	firstMovement := movementTracker.Update([]Vehicle{vehicle}, start)
	firstVehicle, _ := lo.First(firstMovement.Vehicles)
	oldID := firstVehicle.ID

	for _, elapsed := range []time.Duration{13, 26, 39, 52, 60} {
		result := movementTracker.Update(nil, start.Add(elapsed*time.Second))
		if len(result.Vehicles) != 0 {
			t.Fatalf("empty report at %s returned %v", elapsed*time.Second, result.Vehicles)
		}
	}
	if _, found := movementTracker.State().VehicleMovements[oldID]; !found {
		t.Fatalf("vehicle %q expired at 60 seconds", oldID)
	}

	returned := movementTracker.Update([]Vehicle{vehicle}, start.Add(61*time.Second))
	returnedVehicle, _ := lo.First(returned.Vehicles)
	if len(returned.Vehicles) != 1 || returnedVehicle.ID == oldID {
		t.Fatalf("return after 61 seconds = %v, want a new id", returned.Vehicles)
	}
	state := movementTracker.State()
	if len(state.VehicleMovements) != 1 {
		t.Fatalf("movement state after expiry = %+v, want only the present vehicle", state.VehicleMovements)
	}
	if _, found := state.VehicleMovements[oldID]; found {
		t.Fatalf("expired vehicle %q remains in movement state", oldID)
	}
}

func TestMovementFirstSightBesideRoute(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	network := routes.NewNetwork(straightRouteVariants)
	movementTracker := NewMovementTracker(network, movement.State{})
	initialVehicle := vehicleAt("other", 19, 42)
	initialMovement := movementTracker.Update([]Vehicle{initialVehicle}, start)
	if len(initialMovement.Vehicles) != 1 {
		t.Fatalf("initial: want one vehicle, got %d", len(initialMovement.Vehicles))
	}
	firstInitialVehicle, _ := lo.First(initialMovement.Vehicles)
	validateStep(t, 0, movementStep{vehicle: initialVehicle, wantPositionCount: 1}, firstInitialVehicle, geo.Position{})
	reported := vehicleAt("1", 19.0005, 42.000072)
	result := movementTracker.Update([]Vehicle{reported}, start.Add(13*time.Second))
	if len(result.Vehicles) != 1 {
		t.Fatalf("want one vehicle, got %d", len(result.Vehicles))
	}
	got, _ := lo.First(result.Vehicles)
	validateStep(t, 1, movementStep{vehicle: reported, wantPositionCount: 1}, got, geo.Position{})
	placed, found := network.Place("1", reported.position())
	firstGotPosition, _ := lo.First(got.Positions)
	_, hasDirection := firstGotPosition.DirectionDegrees.Get()
	if !found || firstGotPosition.Position != placed || hasDirection {
		t.Fatalf("first sight = %+v, want one placed position %v with no direction", firstGotPosition, placed)
	}
}

func TestMovementJoinUsesRouteDirection(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	network := routes.NewNetwork(straightRouteVariants)
	previousPosition := position(19.0002, 42.000072)
	previousDirection := 180.0
	state := movement.State{
		TrackerState: movement.TrackerState{
			PreviousVehicles:  []movement.TrackedVehicleState{{ID: "vehicle-1", Line: "1", MovementAnchor: previousPosition, LastSeenAt: start, DirectionDegrees: knownDirection(previousDirection)}},
			PreviousCheckedAt: start,
			NextID:            1,
		},
		VehicleMovements: map[string]movement.VehicleMovementState{
			"vehicle-1": {LastReportedPosition: previousPosition, Positions: []movement.MovingPosition{{Position: previousPosition, DirectionDegrees: knownDirection(previousDirection)}}},
		},
	}
	reported := vehicleAt("1", 19.0008, 42)
	result := NewMovementTracker(network, state).Update([]Vehicle{reported}, start.Add(13*time.Second))
	if len(result.Vehicles) != 1 {
		t.Fatalf("want one vehicle, got %d", len(result.Vehicles))
	}
	got, _ := lo.First(result.Vehicles)
	validateStep(t, 0, movementStep{vehicle: reported, wantPositionCount: 14, expectFirstPositionEqualsLastGiven: true}, got, previousPosition)
	firstGotPosition, _ := lo.First(got.Positions)
	firstDirection, hasFirstDirection := firstGotPosition.DirectionDegrees.Get()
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
	movementTracker := NewMovementTracker(network, movement.State{})
	movementTracker.Update([]Vehicle{vehicleAt("1", 19, 42)}, start)
	previous := movementTracker.Update([]Vehicle{vehicleAt("1", 19.001, 42.001)}, start.Add(26*time.Second))
	previousVehicle, _ := lo.First(previous.Vehicles)
	previousPositions := previousVehicle.Positions
	raw, err := json.Marshal(savedRecordForMovementState(movementTracker.State()))
	if err != nil {
		t.Fatal(err)
	}
	var savedRecord liveStorage.Record
	if err := json.Unmarshal(raw, &savedRecord); err != nil {
		t.Fatal(err)
	}
	restoredState := liveStorage.FromRecord(savedRecord, 0).State.MovementState
	result := NewMovementTracker(network, restoredState).Update([]Vehicle{vehicleAt("1", 19.001, 42.001)}, start.Add(39*time.Second))
	if len(result.Vehicles) != 1 {
		t.Fatalf("restored: want one vehicle, got %d", len(result.Vehicles))
	}
	got, _ := lo.First(result.Vehicles)
	if len(got.Positions) != 14 {
		t.Fatalf("restored positions = %d, want 14", len(got.Positions))
	}
	firstGotPosition, _ := lo.First(got.Positions)
	if distanceMetres := geomath.DistanceMetres(firstGotPosition.Position, previousPositions[13].Position); distanceMetres > 0.01 {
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

func runMovementTestCase(t *testing.T, start time.Time, testCase movementTestCase) {
	movementTracker := NewMovementTracker(routes.NewNetwork(testCase.variants), movement.State{})
	var lastGivenOut geo.Position
	for stepIndex, step := range testCase.steps {
		result := movementTracker.Update([]Vehicle{step.vehicle}, start.Add(step.after))
		if len(result.Vehicles) != 1 {
			t.Fatalf("step %d: want one vehicle, got %d", stepIndex, len(result.Vehicles))
		}
		movingVehicle, _ := lo.First(result.Vehicles)
		validateStep(t, stepIndex, step, movingVehicle, lastGivenOut)
		lastMovingPosition, _ := lo.Last(movingVehicle.Positions)
		lastGivenOut = lastMovingPosition.Position
	}
}

func validateStep(t *testing.T, stepIndex int, step movementStep, movingVehicle movement.MovingVehicle, lastGivenOut geo.Position) {
	t.Helper()
	if len(movingVehicle.Positions) != step.wantPositionCount {
		t.Fatalf("step %d: want %d positions, got %d", stepIndex, step.wantPositionCount, len(movingVehicle.Positions))
	}
	firstMovingPosition, _ := lo.First(movingVehicle.Positions)
	if step.expectFirstPositionEqualsLastGiven && firstMovingPosition.Position != lastGivenOut {
		t.Fatalf("step %d: first position %v != last given out %v", stepIndex, firstMovingPosition.Position, lastGivenOut)
	}
	lastMovingPosition, _ := lo.Last(movingVehicle.Positions)
	lastPosition := lastMovingPosition.Position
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
	gotDirection, hasDirection := lastMovingPosition.DirectionDegrees.Get()
	wantDirection, hasWantDirection := step.wantLastDirection.Get()
	if hasDirection != hasWantDirection {
		t.Fatalf("step %d: last direction = %v, want %v", stepIndex, gotDirection, step.wantLastDirection)
	}
	if hasWantDirection && math.Abs(gotDirection-wantDirection) > 0.1 {
		t.Fatalf("step %d: last direction = %v, want %v", stepIndex, gotDirection, wantDirection)
	}
}

func knownDirection(degrees float64) mo.Option[float64] {
	return mo.Some(degrees)
}
