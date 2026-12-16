package vehicles

import (
	"encoding/json"
	"math"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/geomath"
	"github.com/samber/mo"
)

func vehicleAt(route string, longitude, latitude float64) Vehicle {
	return Vehicle{Route: route, Longitude: longitude, Latitude: latitude}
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

// decodeFixtureVehicle reads a fixture vehicle, written as [route, longitude, latitude].
func decodeFixtureVehicle(t *testing.T, row [3]json.RawMessage) Vehicle {
	t.Helper()
	var route string
	var longitude, latitude float64
	if json.Unmarshal(row[0], &route) != nil || json.Unmarshal(row[1], &longitude) != nil || json.Unmarshal(row[2], &latitude) != nil {
		t.Fatalf("row %v", row)
	}
	return vehicleAt(route, longitude, latitude)
}

// directionCases is a local copy of the pinned @ivanov-gv/map-contracts fixture. tests/ checks that the copy is current.
type directionCases struct {
	Cases []struct {
		Name   string               `json:"name"`
		Checks []json.RawMessage    `json:"checks"`
		Want   []mo.Option[float64] `json:"want"`
	} `json:"cases"`
}

// runFixtureChecks feeds a fixture case's checks to a new tracker and returns the last output.
// Each check is [milliseconds since start, [vehicle, ...]].
func runFixtureChecks(t *testing.T, checks []json.RawMessage) []Vehicle {
	t.Helper()
	tracker := NewTracker(TrackerState{})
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
		output = tracker.Update(vehicles, startTime.Add(time.Duration(elapsedMilliseconds)*time.Millisecond))
	}
	vehicles := make([]Vehicle, len(output))
	for index, trackedVehicle := range output {
		vehicles[index] = trackedVehicle.Vehicle
	}
	return vehicles
}

func TestDirectionTracker(t *testing.T) {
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

type trackerStep struct {
	after         time.Duration
	vehicles      []Vehicle
	wantIDs       []string
	wantDirection []bool
}

func checkTrackerStep(t *testing.T, tracker *Tracker, start time.Time, stepIndex int, step trackerStep) {
	t.Helper()
	trackedVehicles := tracker.Update(step.vehicles, start.Add(step.after))
	if trackedVehicles == nil {
		t.Fatalf("step %d: got nil", stepIndex)
	}

	gotIDs := make([]string, len(trackedVehicles))
	for index, trackedVehicle := range trackedVehicles {
		gotIDs[index] = trackedVehicle.ID
	}
	if len(gotIDs) != len(step.wantIDs) {
		t.Fatalf("step %d: ids = %v, want %v", stepIndex, gotIDs, step.wantIDs)
	}
	for index, gotID := range gotIDs {
		if gotID != step.wantIDs[index] {
			t.Fatalf("step %d: ids = %v, want %v", stepIndex, gotIDs, step.wantIDs)
		}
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

func TestTrackerUpdate(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	tests := []struct {
		name  string
		steps []trackerStep
	}{
		{
			name: "first sight assigns a new id and no direction",
			steps: []trackerStep{
				{after: 0, vehicles: []Vehicle{vehicleAt("6A", 19.26, 42.44)}, wantIDs: []string{"1"}, wantDirection: []bool{false}},
			},
		},
		{
			name: "same id after a move",
			steps: []trackerStep{
				{after: 0, vehicles: []Vehicle{vehicleAt("6A", 19.26, 42.44)}, wantIDs: []string{"1"}, wantDirection: []bool{false}},
				{after: 13 * time.Second, vehicles: []Vehicle{vehicleAt("6A", 19.261, 42.44)}, wantIDs: []string{"1"}, wantDirection: []bool{true}},
			},
		},
		{
			name: "two buses of one line keep their ids when they pass each other at a plausible distance",
			steps: []trackerStep{
				{
					after: 0,
					vehicles: []Vehicle{
						vehicleAt("6", 19.26, 42.440),
						vehicleAt("6", 19.26, 42.442),
					},
					wantIDs: []string{"1", "2"},
				},
				{
					// Both buses cross and reverse their order along the route.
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
			steps: []trackerStep{
				{after: 0, vehicles: []Vehicle{vehicleAt("6A", 19.26, 42.44)}, wantIDs: []string{"1"}},
				{after: 2 * time.Minute, vehicles: []Vehicle{vehicleAt("6A", 19.26, 42.44)}, wantIDs: []string{"2"}},
			},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			tracker := NewTracker(TrackerState{})
			for stepIndex, step := range test.steps {
				checkTrackerStep(t, tracker, start, stepIndex, step)
			}
		})
	}
}

func TestTrackerKeepsAlternatingVehicles(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	tracker := NewTracker(TrackerState{})
	firstPosition := geo.Position{Longitude: 19, Latitude: 42}
	secondPosition := geomath.Move(firstPosition, 5_000, 0)
	positions := []geo.Position{firstPosition, secondPosition}
	wantIDs := []string{"1", "2"}

	for reportIndex := range 6 {
		vehicleIndex := reportIndex % len(positions)
		position := positions[vehicleIndex]
		vehicles := tracker.Update(
			[]Vehicle{vehicleAt("16", position.Longitude, position.Latitude)},
			start.Add(time.Duration(reportIndex)*13*time.Second),
		)
		if len(vehicles) != 1 || vehicles[0].ID != wantIDs[vehicleIndex] {
			t.Fatalf("report %d ids = %v, want [%s]", reportIndex+1, vehicles, wantIDs[vehicleIndex])
		}
	}

	if len(tracker.State().PreviousVehicles) != len(wantIDs) {
		t.Fatalf("remembered vehicles = %+v, want both ids", tracker.State().PreviousVehicles)
	}
}

func TestTrackerPrioritizesLastReportOverRememberedVehicles(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	origin := geo.Position{Longitude: 19, Latitude: 42}
	olderA := geomath.Move(origin, 130, 0)
	olderB := geomath.Move(origin, -380, 0)
	currentB := geomath.Move(origin, -250, 0)
	tracker := NewTracker(TrackerState{})

	tracker.Update([]Vehicle{
		vehicleAt("16", olderA.Longitude, olderA.Latitude),
		vehicleAt("16", olderB.Longitude, olderB.Latitude),
	}, start.Add(-13*time.Second))
	firstReport := tracker.Update([]Vehicle{
		vehicleAt("16", origin.Longitude, origin.Latitude),
		vehicleAt("16", currentB.Longitude, currentB.Latitude),
	}, start)
	if len(firstReport) != 2 || firstReport[0].ID != "1" || firstReport[1].ID != "2" {
		t.Fatalf("first report ids = %v, want [1 2]", firstReport)
	}
	aDirection, hasDirection := firstReport[0].Vehicle.DirectionDegrees.Get()
	if !hasDirection || math.Abs(aDirection-270) > 0.1 {
		t.Fatalf("A direction = %v, want west (270)", aDirection)
	}

	middleB := geomath.Move(origin, -130, 0)
	tracker.Update([]Vehicle{vehicleAt("16", middleB.Longitude, middleB.Latitude)}, start.Add(13*time.Second))
	lastB := geomath.Move(origin, -10, 0)
	lastReport := tracker.Update([]Vehicle{vehicleAt("16", lastB.Longitude, lastB.Latitude)}, start.Add(26*time.Second))
	if len(lastReport) != 1 || lastReport[0].ID != "2" {
		t.Fatalf("last report = %v, want bus B id 2", lastReport)
	}
	bDirection, hasDirection := lastReport[0].Vehicle.DirectionDegrees.Get()
	if !hasDirection || math.Abs(bDirection-90) > 0.1 {
		t.Fatalf("B direction = %v, want east (90)", bDirection)
	}
}

func TestTrackerMatchingUsesTimeSinceBusLastSeen(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	tracker := NewTracker(TrackerState{})
	firstPosition := geo.Position{Longitude: 19, Latitude: 42}
	firstReport := tracker.Update([]Vehicle{vehicleAt("16", firstPosition.Longitude, firstPosition.Latitude)}, start)
	if len(firstReport) != 1 || firstReport[0].ID != "1" {
		t.Fatalf("first report = %v, want id 1", firstReport)
	}

	for _, elapsed := range []time.Duration{13, 26} {
		tracker.Update(nil, start.Add(elapsed*time.Second))
	}
	returnedPosition := geomath.Move(firstPosition, 750, 0)
	returned := tracker.Update([]Vehicle{
		vehicleAt("16", returnedPosition.Longitude, returnedPosition.Latitude),
	}, start.Add(39*time.Second))
	if len(returned) != 1 || returned[0].ID != "1" {
		t.Fatalf("return after two missing reports = %v, want remembered id 1", returned)
	}
}

func TestTrackerMatchesNearestRememberedVehicle(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	tracker := NewTracker(TrackerState{})
	firstPosition := geo.Position{Longitude: 19, Latitude: 42}
	secondPosition := geomath.Move(firstPosition, 400, 0)
	tracker.Update([]Vehicle{
		vehicleAt("16", firstPosition.Longitude, firstPosition.Latitude),
		vehicleAt("16", secondPosition.Longitude, secondPosition.Latitude),
	}, start)

	currentPosition := geomath.Move(firstPosition, 410, 0)
	vehicles := tracker.Update([]Vehicle{
		vehicleAt("16", currentPosition.Longitude, currentPosition.Latitude),
	}, start.Add(13*time.Second))
	if len(vehicles) != 1 || vehicles[0].ID != "2" {
		t.Fatalf("present vehicle id = %v, want nearest remembered id 2", vehicles)
	}
	if len(tracker.State().PreviousVehicles) != 2 {
		t.Fatalf("remembered vehicles = %+v, want present and missing buses", tracker.State().PreviousVehicles)
	}
}

func TestTrackerExpiresMissingVehicleAfterSixtySeconds(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	tracker := NewTracker(TrackerState{})
	vehicle := vehicleAt("16", 19, 42)
	firstReport := tracker.Update([]Vehicle{vehicle}, start)
	if len(firstReport) != 1 || firstReport[0].ID != "1" {
		t.Fatalf("first report = %v, want id 1", firstReport)
	}

	for _, elapsed := range []time.Duration{13, 26, 39, 52, 60} {
		trackedVehicles := tracker.Update(nil, start.Add(elapsed*time.Second))
		if len(trackedVehicles) != 0 {
			t.Fatalf("empty report at %s returned %v", elapsed*time.Second, trackedVehicles)
		}
	}
	if len(tracker.State().PreviousVehicles) != 1 {
		t.Fatalf("vehicle expired at 60 seconds: %+v", tracker.State().PreviousVehicles)
	}

	returned := tracker.Update([]Vehicle{vehicle}, start.Add(61*time.Second))
	if len(returned) != 1 || returned[0].ID != "2" {
		t.Fatalf("return after 61 seconds = %v, want new id 2", returned)
	}
	state := tracker.State()
	if len(state.PreviousVehicles) != 1 || state.PreviousVehicles[0].ID != "2" {
		t.Fatalf("state after expiry = %+v, want only id 2", state.PreviousVehicles)
	}
}

func TestTrackerStateRoundTrip(t *testing.T) {
	start := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	tracker := NewTracker(TrackerState{})
	tracker.Update([]Vehicle{vehicleAt("6A", 19.26, 42.44)}, start)
	tracker.Update([]Vehicle{vehicleAt("6A", 19.261, 42.44)}, start.Add(13*time.Second))

	raw, err := json.Marshal(tracker.State())
	if err != nil {
		t.Fatal(err)
	}
	var state TrackerState
	if err := json.Unmarshal(raw, &state); err != nil {
		t.Fatal(err)
	}
	restored := NewTracker(state)

	got := restored.Update([]Vehicle{vehicleAt("6A", 19.262, 42.44)}, start.Add(26*time.Second))
	if len(got) != 1 || got[0].ID != "1" {
		t.Fatalf("id = %v, want 1", got)
	}
	if _, isKnown := got[0].Vehicle.DirectionDegrees.Get(); !isKnown {
		t.Fatal("direction missing after state round trip")
	}

	directionState := TrackerState{PreviousVehicles: []TrackedVehicleState{
		{ID: "north", Direction: mo.Some(0.0)},
		{ID: "unknown", Direction: mo.None[float64]()},
	}}
	directionJSON, err := json.Marshal(directionState)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(directionJSON), `"direction":0`) || !strings.Contains(string(directionJSON), `"direction":null`) {
		t.Fatalf("direction JSON = %s, want 0 and null", directionJSON)
	}
	var restoredDirectionState TrackerState
	if err := json.Unmarshal(directionJSON, &restoredDirectionState); err != nil {
		t.Fatal(err)
	}
	knownDirection, isKnown := restoredDirectionState.PreviousVehicles[0].Direction.Get()
	if !isKnown || knownDirection != 0 {
		t.Fatalf("north direction = %v/%v, want 0/known", knownDirection, isKnown)
	}
	if _, isKnown := restoredDirectionState.PreviousVehicles[1].Direction.Get(); isKnown {
		t.Fatal("unknown direction became known after JSON round trip")
	}
}

func TestDirectionStaysBelow360(t *testing.T) {
	tracker := NewTracker(TrackerState{})
	tracker.Update([]Vehicle{vehicleAt("6", 19.26, 42.44)}, startTime)
	// almost due north, slightly west: rounds to 360.0 before wrapping
	output := tracker.Update([]Vehicle{vehicleAt("6", 19.2599999, 42.441)}, startTime.Add(13*time.Second))
	got, _ := output[0].Vehicle.DirectionDegrees.Get()
	if got < 0 || got >= 360 {
		t.Fatalf("direction = %v, want [0, 360)", got)
	}
}
