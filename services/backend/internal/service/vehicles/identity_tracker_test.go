package vehicles

import (
	"encoding/json"
	"math"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	liveStorage "github.com/ivanov-gv/cg-map/services/backend/internal/storage/livestate"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/geomath"
	"github.com/samber/lo"
	"github.com/samber/mo"
)

const (
	fixtureLineIndex      = 0
	fixtureLongitudeIndex = 1
	fixtureLatitudeIndex  = 2
)

func vehicleAt(line string, longitude, latitude float64) Vehicle {
	return Vehicle{Route: line, Longitude: longitude, Latitude: latitude}
}

func savedRecordForMovementState(state movement.State) liveStorage.Record {
	return liveStorage.ToRecord(modelLive.Saved{State: modelLive.State{MovementState: state}})
}

// directions returns each vehicle's direction, or -1 without one.
func directions(vehicles []Vehicle) []float64 {
	result := make([]float64, len(vehicles))
	for index, vehicle := range vehicles {
		result[index] = -1
		direction, isKnown := vehicle.DirectionDegrees.Get()
		if isKnown {
			result[index] = direction
		}
	}
	return result
}

// decodeFixtureVehicle reads a fixture vehicle, written as [line, longitude, latitude].
func decodeFixtureVehicle(t *testing.T, row [3]json.RawMessage) Vehicle {
	t.Helper()
	var line string
	var longitude, latitude float64
	lineErr := json.Unmarshal(row[fixtureLineIndex], &line)
	longitudeErr := json.Unmarshal(row[fixtureLongitudeIndex], &longitude)
	latitudeErr := json.Unmarshal(row[fixtureLatitudeIndex], &latitude)
	if lineErr != nil || longitudeErr != nil || latitudeErr != nil {
		t.Fatalf("row %v", row)
	}
	return vehicleAt(line, longitude, latitude)
}

// directionCases is a local copy of the pinned @ivanov-gv/map-contracts fixture. tests/ checks that the copy is current.
type directionCases struct {
	Cases []struct {
		Name   string               `json:"name"`
		Checks []json.RawMessage    `json:"checks"`
		Want   []mo.Option[float64] `json:"want"`
	} `json:"cases"`
}

// runFixtureChecks feeds a fixture case's checks to a new identity tracker and returns the last output.
// Each check is [milliseconds since start, [vehicle, ...]].
func runFixtureChecks(t *testing.T, checks []json.RawMessage) []Vehicle {
	t.Helper()
	identityTracker := NewIdentityTracker(movement.TrackerState{})
	var output []TrackedVehicle
	for _, check := range checks {
		var elapsedMilliseconds int64
		var rows [][3]json.RawMessage
		err := json.Unmarshal(check, &[]any{&elapsedMilliseconds, &rows})
		if err != nil {
			t.Fatalf("check %s: %v", check, err)
		}
		vehicles := make([]Vehicle, len(rows))
		for index, row := range rows {
			vehicles[index] = decodeFixtureVehicle(t, row)
		}
		output = identityTracker.Update(vehicles, startTime.Add(time.Duration(elapsedMilliseconds)*time.Millisecond))
	}
	vehicles := make([]Vehicle, len(output))
	for index, trackedVehicle := range output {
		vehicles[index] = trackedVehicle.Vehicle
	}
	return vehicles
}

func TestIdentityTrackerDirections(t *testing.T) {
	raw, err := os.ReadFile("testdata/vehicle-direction-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture directionCases
	err = json.Unmarshal(raw, &fixture)
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range fixture.Cases {
		t.Run(test.Name, func(t *testing.T) {
			got := directions(runFixtureChecks(t, test.Checks))
			if len(got) != len(test.Want) {
				t.Fatalf("directions = %v, want %d vehicles", got, len(test.Want))
			}
			// fixture directions have one decimal place, so allow one rounding step
			const directionTolerance = 0.11
			for index, want := range test.Want {
				wantDirection, isKnown := want.Get()
				isUnknownAsExpected := !isKnown && got[index] == -1
				isNearExpected := isKnown && math.Abs(got[index]-wantDirection) <= directionTolerance
				if !isUnknownAsExpected && !isNearExpected {
					t.Fatalf("vehicle %d direction = %v, want %v", index, got[index], formatWant(want))
				}
			}
		})
	}
}

func formatWant(want mo.Option[float64]) any {
	direction, isKnown := want.Get()
	if !isKnown {
		return "none"
	}
	return direction
}

type identityTrackerStep struct {
	after         time.Duration
	vehicles      []Vehicle
	wantIDs       []string
	wantDirection []bool
}

func checkIdentityTrackerStep(t *testing.T, identityTracker *IdentityTracker, start time.Time, stepIndex int, step identityTrackerStep) {
	t.Helper()
	trackedVehicles := identityTracker.Update(step.vehicles, start.Add(step.after))
	if trackedVehicles == nil {
		t.Fatalf("step %d: got nil", stepIndex)
	}

	gotIDs := make([]string, len(trackedVehicles))
	for index, trackedVehicle := range trackedVehicles {
		gotIDs[index] = trackedVehicle.ID
	}
	if !slices.Equal(gotIDs, step.wantIDs) {
		t.Fatalf("step %d: ids = %v, want %v", stepIndex, gotIDs, step.wantIDs)
	}
	if step.wantDirection == nil {
		return
	}
	for index, trackedVehicle := range trackedVehicles {
		_, hasDirection := trackedVehicle.Vehicle.DirectionDegrees.Get()
		if hasDirection != step.wantDirection[index] {
			t.Fatalf("step %d vehicle %d has direction = %v, want %v", stepIndex, index, hasDirection, step.wantDirection[index])
		}
	}
}

func TestIdentityTrackerUpdate(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	tests := []struct {
		name  string
		steps []identityTrackerStep
	}{
		{
			name: "first sight assigns a new id and no direction",
			steps: []identityTrackerStep{
				{after: 0, vehicles: []Vehicle{vehicleAt("6A", 19.26, 42.44)}, wantIDs: []string{"1"}, wantDirection: []bool{false}},
			},
		},
		{
			name: "same id after a move",
			steps: []identityTrackerStep{
				{after: 0, vehicles: []Vehicle{vehicleAt("6A", 19.26, 42.44)}, wantIDs: []string{"1"}, wantDirection: []bool{false}},
				{after: 13 * time.Second, vehicles: []Vehicle{vehicleAt("6A", 19.261, 42.44)}, wantIDs: []string{"1"}, wantDirection: []bool{true}},
			},
		},
		{
			name: "two vehicles of one line keep their ids when they pass each other at a plausible distance",
			steps: []identityTrackerStep{
				{
					after: 0,
					vehicles: []Vehicle{
						vehicleAt("6", 19.26, 42.440),
						vehicleAt("6", 19.26, 42.442),
					},
					wantIDs: []string{"1", "2"},
				},
				{
					// Both vehicles cross and reverse their order along the line.
					after: 13 * time.Second,
					vehicles: []Vehicle{
						vehicleAt("6", 19.26, 42.4415),
						vehicleAt("6", 19.26, 42.4405),
					},
					wantIDs:       []string{"2", "1"},
					wantDirection: []bool{true, true},
				},
			},
		},
		{
			name: "gap gives new ids that were never used",
			steps: []identityTrackerStep{
				{after: 0, vehicles: []Vehicle{vehicleAt("6A", 19.26, 42.44)}, wantIDs: []string{"1"}},
				{after: 2 * time.Minute, vehicles: []Vehicle{vehicleAt("6A", 19.26, 42.44)}, wantIDs: []string{"2"}},
			},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			identityTracker := NewIdentityTracker(movement.TrackerState{})
			for stepIndex, step := range test.steps {
				checkIdentityTrackerStep(t, identityTracker, start, stepIndex, step)
			}
		})
	}
}

func TestIdentityTrackerKeepsAlternatingVehicles(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	identityTracker := NewIdentityTracker(movement.TrackerState{})
	firstPosition := geo.Position{Longitude: 19, Latitude: 42}
	secondPosition := geomath.Move(firstPosition, 5_000, 0)
	positions := []geo.Position{firstPosition, secondPosition}
	wantIDs := []string{"1", "2"}

	for reportIndex := range 6 {
		vehicleIndex := reportIndex % len(positions)
		position := positions[vehicleIndex]
		vehicles := identityTracker.Update(
			[]Vehicle{vehicleAt("16", position.Longitude, position.Latitude)},
			start.Add(time.Duration(reportIndex)*13*time.Second),
		)
		firstVehicle, hasVehicle := lo.First(vehicles)
		if len(vehicles) != 1 || !hasVehicle || firstVehicle.ID != wantIDs[vehicleIndex] {
			t.Fatalf("report %d ids = %v, want [%s]", reportIndex+1, vehicles, wantIDs[vehicleIndex])
		}
	}

	if len(identityTracker.State().PreviousVehicles) != len(wantIDs) {
		t.Fatalf("remembered vehicles = %+v, want both ids", identityTracker.State().PreviousVehicles)
	}
}

func TestIdentityTrackerPrioritizesLastReportOverRememberedVehicles(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	origin := geo.Position{Longitude: 19, Latitude: 42}
	olderA := geomath.Move(origin, 130, 0)
	olderB := geomath.Move(origin, -380, 0)
	currentB := geomath.Move(origin, -250, 0)
	identityTracker := NewIdentityTracker(movement.TrackerState{})

	identityTracker.Update([]Vehicle{
		vehicleAt("16", olderA.Longitude, olderA.Latitude),
		vehicleAt("16", olderB.Longitude, olderB.Latitude),
	}, start.Add(-13*time.Second))
	firstReport := identityTracker.Update([]Vehicle{
		vehicleAt("16", origin.Longitude, origin.Latitude),
		vehicleAt("16", currentB.Longitude, currentB.Latitude),
	}, start)
	firstReportedA, _ := lo.First(firstReport)
	firstReportedB, _ := lo.Last(firstReport)
	if len(firstReport) != 2 || firstReportedA.ID != "1" || firstReportedB.ID != "2" {
		t.Fatalf("first report ids = %v, want [1 2]", firstReport)
	}
	aDirection, hasDirection := firstReportedA.Vehicle.DirectionDegrees.Get()
	if !hasDirection || math.Abs(aDirection-270) > 0.1 {
		t.Fatalf("A direction = %v, want west (270)", aDirection)
	}

	middleB := geomath.Move(origin, -130, 0)
	identityTracker.Update([]Vehicle{vehicleAt("16", middleB.Longitude, middleB.Latitude)}, start.Add(13*time.Second))
	lastB := geomath.Move(origin, -10, 0)
	lastReport := identityTracker.Update([]Vehicle{vehicleAt("16", lastB.Longitude, lastB.Latitude)}, start.Add(26*time.Second))
	lastReportedVehicle, _ := lo.First(lastReport)
	if len(lastReport) != 1 || lastReportedVehicle.ID != "2" {
		t.Fatalf("last report = %v, want vehicle B id 2", lastReport)
	}
	bDirection, hasDirection := lastReportedVehicle.Vehicle.DirectionDegrees.Get()
	if !hasDirection || math.Abs(bDirection-90) > 0.1 {
		t.Fatalf("B direction = %v, want east (90)", bDirection)
	}
}

func TestIdentityTrackerMatchingUsesTimeSinceVehicleLastSeen(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	identityTracker := NewIdentityTracker(movement.TrackerState{})
	firstPosition := geo.Position{Longitude: 19, Latitude: 42}
	firstReport := identityTracker.Update([]Vehicle{vehicleAt("16", firstPosition.Longitude, firstPosition.Latitude)}, start)
	firstVehicle, _ := lo.First(firstReport)
	if len(firstReport) != 1 || firstVehicle.ID != "1" {
		t.Fatalf("first report = %v, want id 1", firstReport)
	}

	for _, elapsed := range []time.Duration{13, 26} {
		identityTracker.Update(nil, start.Add(elapsed*time.Second))
	}
	returnedPosition := geomath.Move(firstPosition, 750, 0)
	returned := identityTracker.Update([]Vehicle{
		vehicleAt("16", returnedPosition.Longitude, returnedPosition.Latitude),
	}, start.Add(39*time.Second))
	returnedVehicle, _ := lo.First(returned)
	if len(returned) != 1 || returnedVehicle.ID != "1" {
		t.Fatalf("return after two missing reports = %v, want remembered id 1", returned)
	}
}

func TestIdentityTrackerMatchesNearestRememberedVehicle(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	identityTracker := NewIdentityTracker(movement.TrackerState{})
	firstPosition := geo.Position{Longitude: 19, Latitude: 42}
	secondPosition := geomath.Move(firstPosition, 400, 0)
	identityTracker.Update([]Vehicle{
		vehicleAt("16", firstPosition.Longitude, firstPosition.Latitude),
		vehicleAt("16", secondPosition.Longitude, secondPosition.Latitude),
	}, start)

	currentPosition := geomath.Move(firstPosition, 410, 0)
	vehicles := identityTracker.Update([]Vehicle{
		vehicleAt("16", currentPosition.Longitude, currentPosition.Latitude),
	}, start.Add(13*time.Second))
	presentVehicle, _ := lo.First(vehicles)
	if len(vehicles) != 1 || presentVehicle.ID != "2" {
		t.Fatalf("present vehicle id = %v, want nearest remembered id 2", vehicles)
	}
	if len(identityTracker.State().PreviousVehicles) != 2 {
		t.Fatalf("remembered vehicles = %+v, want present and missing vehicles", identityTracker.State().PreviousVehicles)
	}
}

func TestIdentityTrackerExpiresMissingVehicleAfterSixtySeconds(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	identityTracker := NewIdentityTracker(movement.TrackerState{})
	vehicle := vehicleAt("16", 19, 42)
	firstReport := identityTracker.Update([]Vehicle{vehicle}, start)
	firstVehicle, _ := lo.First(firstReport)
	if len(firstReport) != 1 || firstVehicle.ID != "1" {
		t.Fatalf("first report = %v, want id 1", firstReport)
	}

	for _, elapsed := range []time.Duration{13, 26, 39, 52, 60} {
		trackedVehicles := identityTracker.Update(nil, start.Add(elapsed*time.Second))
		if len(trackedVehicles) != 0 {
			t.Fatalf("empty report at %s returned %v", elapsed*time.Second, trackedVehicles)
		}
	}
	if len(identityTracker.State().PreviousVehicles) != 1 {
		t.Fatalf("vehicle expired at 60 seconds: %+v", identityTracker.State().PreviousVehicles)
	}

	returned := identityTracker.Update([]Vehicle{vehicle}, start.Add(61*time.Second))
	returnedVehicle, _ := lo.First(returned)
	if len(returned) != 1 || returnedVehicle.ID != "2" {
		t.Fatalf("return after 61 seconds = %v, want new id 2", returned)
	}
	state := identityTracker.State()
	onlyRemembered, _ := lo.First(state.PreviousVehicles)
	if len(state.PreviousVehicles) != 1 || onlyRemembered.ID != "2" {
		t.Fatalf("state after expiry = %+v, want only id 2", state.PreviousVehicles)
	}
}

func TestIdentityTrackerStateRoundTrip(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	identityTracker := NewIdentityTracker(movement.TrackerState{})
	identityTracker.Update([]Vehicle{vehicleAt("6A", 19.26, 42.44)}, start)
	identityTracker.Update([]Vehicle{vehicleAt("6A", 19.261, 42.44)}, start.Add(13*time.Second))

	raw, err := json.Marshal(savedRecordForMovementState(movement.State{TrackerState: identityTracker.State()}))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"line":"6A"`) {
		t.Fatalf("state JSON = %s, want line field", raw)
	}
	var savedRecord liveStorage.Record
	if err := json.Unmarshal(raw, &savedRecord); err != nil {
		t.Fatal(err)
	}
	restoredState := liveStorage.FromRecord(savedRecord, 0).State.MovementState.TrackerState
	restored := NewIdentityTracker(restoredState)

	got := restored.Update([]Vehicle{vehicleAt("6A", 19.262, 42.44)}, start.Add(26*time.Second))
	restoredVehicle, _ := lo.First(got)
	if len(got) != 1 || restoredVehicle.ID != "1" {
		t.Fatalf("id = %v, want 1", got)
	}
	if _, isKnown := restoredVehicle.Vehicle.DirectionDegrees.Get(); !isKnown {
		t.Fatal("direction missing after state round trip")
	}

	directionState := movement.TrackerState{PreviousVehicles: []movement.TrackedVehicleState{
		{ID: "north", DirectionDegrees: mo.Some(0.0)},
		{ID: "unknown", DirectionDegrees: mo.None[float64]()},
	}}
	directionJSON, err := json.Marshal(savedRecordForMovementState(movement.State{TrackerState: directionState}))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(directionJSON), `"directionDegrees":0`) || !strings.Contains(string(directionJSON), `"directionDegrees":null`) {
		t.Fatalf("directionDegrees JSON = %s, want 0 and null", directionJSON)
	}
	var restoredDirectionRecord liveStorage.Record
	if err := json.Unmarshal(directionJSON, &restoredDirectionRecord); err != nil {
		t.Fatal(err)
	}
	restoredDirectionState := liveStorage.FromRecord(restoredDirectionRecord, 0).State.MovementState.TrackerState
	northState, _ := lo.First(restoredDirectionState.PreviousVehicles)
	directionDegrees, isKnown := northState.DirectionDegrees.Get()
	if !isKnown || directionDegrees != 0 {
		t.Fatalf("north direction = %v/%v, want 0/known", directionDegrees, isKnown)
	}
	unknownState, _ := lo.Last(restoredDirectionState.PreviousVehicles)
	if _, isKnown := unknownState.DirectionDegrees.Get(); isKnown {
		t.Fatal("unknown direction became known after JSON round trip")
	}
}

func TestIdentityTrackerDirectionStaysBelow360(t *testing.T) {
	identityTracker := NewIdentityTracker(movement.TrackerState{})
	identityTracker.Update([]Vehicle{vehicleAt("6", 19.26, 42.44)}, startTime)
	// almost due north, slightly west: rounds to 360.0 before wrapping
	output := identityTracker.Update([]Vehicle{vehicleAt("6", 19.2599999, 42.441)}, startTime.Add(13*time.Second))
	firstOutput, _ := lo.First(output)
	got, isKnown := firstOutput.Vehicle.DirectionDegrees.Get()
	if !isKnown || got < 0 || got >= 360 {
		t.Fatalf("direction = %v, want [0, 360)", got)
	}
}

func TestIdentityTrackerBorderForMovement(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	identityTracker := NewIdentityTracker(movement.TrackerState{})
	if !identityTracker.PreviousCheckedAt().IsZero() {
		t.Fatalf("initial PreviousCheckedAt = %v, want zero", identityTracker.PreviousCheckedAt())
	}

	firstSight := identityTracker.Update([]Vehicle{vehicleAt("6A", 19.26, 42.44)}, start)
	firstTracked, _ := lo.First(firstSight)
	if firstTracked.WasReportedLastCheck || !identityTracker.PreviousCheckedAt().Equal(start) {
		t.Fatalf("first sight = %+v, previousCheckedAt = %v", firstTracked, identityTracker.PreviousCheckedAt())
	}

	consecutiveCheck := start.Add(13 * time.Second)
	secondSight := identityTracker.Update([]Vehicle{vehicleAt("6A", 19.261, 42.44)}, consecutiveCheck)
	secondTracked, _ := lo.First(secondSight)
	if !secondTracked.WasReportedLastCheck || !identityTracker.PreviousCheckedAt().Equal(consecutiveCheck) {
		t.Fatalf("consecutive sight = %+v, want WasReportedLastCheck true", secondTracked)
	}

	identityTracker.Update(nil, start.Add(26*time.Second))
	if !slices.Equal(identityTracker.RememberedVehicleIDs(), []string{"1"}) {
		t.Fatalf("remembered after missing report = %v, want [1]", identityTracker.RememberedVehicleIDs())
	}

	returned := identityTracker.Update([]Vehicle{vehicleAt("6A", 19.262, 42.44)}, start.Add(39*time.Second))
	returnedTracked, _ := lo.First(returned)
	if returnedTracked.ID != "1" || returnedTracked.WasReportedLastCheck {
		t.Fatalf("returned after missing report = %+v, want id 1 and WasReportedLastCheck false", returnedTracked)
	}
}
