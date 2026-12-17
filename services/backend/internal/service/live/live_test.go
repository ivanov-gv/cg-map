package live

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	generatedRoutes "github.com/ivanov-gv/cg-map/services/backend/gen/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
	"github.com/samber/mo"
)

func TestLiveMessageFixture(t *testing.T) {
	data, err := os.ReadFile("testdata/live-message.json")
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var fixture Message
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatalf("unmarshal fixture: %v", err)
	}

	sentAt, _ := time.Parse(time.RFC3339Nano, fixture.SentAt)
	state := buildFixtureState(fixture)
	msg := state.Message(sentAt)

	var wantBuf, gotBuf bytes.Buffer
	if err := json.Compact(&wantBuf, data); err != nil {
		t.Fatalf("compact fixture: %v", err)
	}
	if err := json.Compact(&gotBuf, mustMarshal(t, msg)); err != nil {
		t.Fatalf("compact message: %v", err)
	}
	if wantBuf.String() != gotBuf.String() {
		t.Errorf("fixture mismatch:\nwant: %s\ngot:  %s", wantBuf.String(), gotBuf.String())
	}
}

func buildFixtureState(fixture Message) State {
	startsAt, _ := time.Parse(time.RFC3339Nano, fixture.Vehicles.StartsAt)
	trustedUntil, _ := time.Parse(time.RFC3339Nano, fixture.Vehicles.TrustedUntil)

	lastMovement := movement.Movement{
		StartsAt:     startsAt,
		TrustedUntil: trustedUntil,
		Vehicles: []movement.MovingVehicle{
			{ID: "17", Line: "6A", Positions: []movement.MovingPosition{{Position: geoPosition(19.26, 42.44), DirectionDegrees: mo.None[float64]()}}},
			{ID: "18", Line: "15|7", Positions: []movement.MovingPosition{
				{Position: geoPosition(19.26, 42.44), DirectionDegrees: mo.Some(90.0)},
				{Position: geoPosition(19.2601, 42.44), DirectionDegrees: mo.Some(90.0)},
				{Position: geoPosition(19.2601, 42.4401), DirectionDegrees: mo.Some(0.0)},
			}},
		},
	}

	lastCarPark := carpark.Report{
		UpdatedAt: time.Date(2026, 12, 15, 21, 18, 18, 943000000, time.UTC),
		IsStale:   false,
		CarParks: []carpark.CarPark{
			{ID: 5, FreeSpots: mo.Some(308)},
			{ID: 6, FreeSpots: mo.Some(0)},
		},
	}

	return State{LastMovement: lastMovement, LastCarPark: lastCarPark}
}

func TestPartsExpireIndependently(t *testing.T) {
	network := loadNetwork(t)
	baseTime := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)

	state := State{}
	// Vehicle report at baseTime
	state = Apply(state, network, busReport(baseTime, vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44}), baseTime)
	// Car parks applied 30s later, so they expire 30s after vehicles
	carParkTime := baseTime.Add(30 * time.Second)
	state = Apply(state, network, carParkReport(carParkTime, false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}), carParkTime)

	// Both parts present at baseTime
	msg := state.Message(baseTime)
	if msg.Vehicles == nil || msg.CarParks == nil {
		t.Fatal("both parts should be present")
	}

	// Advance past vehicle expiry only (61s after vehicle check)
	now := baseTime.Add(61 * time.Second)
	msg = state.Message(now)
	if msg.Vehicles != nil {
		t.Error("vehicles should be expired")
	}
	if msg.CarParks == nil {
		t.Error("car parks should still be present")
	}

	// Advance past car park expiry (30s more = 91s after vehicle check, 61s after car park update)
	now = now.Add(31 * time.Second)
	msg = state.Message(now)
	if msg.CarParks != nil {
		t.Error("car parks should be expired")
	}
}

func TestStateJSONRoundTripContinuesIDs(t *testing.T) {
	network := loadNetwork(t)
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)

	state := State{}
	state = Apply(state, network, busReport(now, vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44}), now)
	state = Apply(state, network, carParkReport(now, false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}), now)
	previousMessage := state.Message(now)
	if previousMessage.Vehicles == nil || len(previousMessage.Vehicles.Items) != 1 || len(previousMessage.Vehicles.Items[0].Positions) == 0 {
		t.Fatalf("expected vehicle position before loading, got %v", previousMessage.Vehicles)
	}
	previousPositions := previousMessage.Vehicles.Items[0].Positions
	lastPositionBeforeLoading := previousPositions[len(previousPositions)-1]

	data := mustMarshal(t, state)
	var loaded State
	if err := json.Unmarshal(data, &loaded); err != nil {
		t.Fatalf("unmarshal state: %v", err)
	}
	loadedBeforeUpdate := loaded.Message(now)
	if loadedBeforeUpdate.Vehicles == nil || len(loadedBeforeUpdate.Vehicles.Items) != 1 || len(loadedBeforeUpdate.Vehicles.Items[0].Positions) == 0 {
		t.Fatalf("expected vehicle after loading, got %v", loadedBeforeUpdate.Vehicles)
	}
	// Apply one more report after loading
	now = now.Add(time.Second)
	loaded = Apply(loaded, network, busReport(now, vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.2601, Latitude: 42.44}), now)

	msg := loaded.Message(now)
	if msg.Vehicles == nil || len(msg.Vehicles.Items) != 1 || msg.Vehicles.Items[0].ID != "1" {
		t.Fatalf("expected same ID after round trip, got %v", msg.Vehicles)
	}
	if got := msg.Vehicles.Items[0].Positions[0]; !reflect.DeepEqual(got, lastPositionBeforeLoading) {
		t.Errorf("first position after loading = %v, want previous last position %v", got, lastPositionBeforeLoading)
	}
}

func TestReportsThatMustNotChangeState(t *testing.T) {
	network := loadNetwork(t)
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)

	// Setup initial state
	state := State{}
	state = Apply(state, network, busReport(now, vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44}), now)
	state = Apply(state, network, carParkReport(now, false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}), now)

	tests := []struct {
		name   string
		report Report
	}{
		{"future vehicle report", busReport(now.Add(61*time.Second), vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44})},
		{"old vehicle report", busReport(now.Add(-61*time.Second), vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44})},
		{"repeated vehicle report", busReport(now, vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44})},
		{"broken vehicle rows", busReport(now.Add(time.Second), vehicles.UpstreamVehicle{Route: "6A", Longitude: 0, Latitude: 0})},
		{"older car park report", carParkReport(now.Add(-10*time.Second), false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(100)})},
		{"future car park report", carParkReport(now.Add(61*time.Second), false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(100)})},
	}

	for _, testCase := range tests {
		t.Run(testCase.name, func(t *testing.T) {
			got := Apply(state, network, testCase.report, now)
			if !reflect.DeepEqual(got, state) {
				t.Errorf("state changed: got %#v", got)
			}
		})
	}
}

func TestStaleCarParkReportKeepsStoredTimestampAndAllowsNewReport(t *testing.T) {
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)
	state := Apply(State{}, nil, carParkReport(now, false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}), now)
	futureReportAt := time.Date(2099, 1, 1, 0, 0, 0, 0, time.UTC)
	state = Apply(state, nil, carParkReport(futureReportAt, true, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}), now)
	if msg := state.Message(now); msg.CarParks != nil {
		t.Fatalf("stale report left car parks visible: %v", msg.CarParks)
	}
	if !state.LastCarPark.IsStale || !state.LastCarPark.UpdatedAt.Equal(now) {
		t.Fatalf("stale report changed stored timestamp: %+v", state.LastCarPark)
	}

	newerArrival := now.Add(time.Second)
	state = Apply(state, nil, carParkReport(newerArrival, false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(301)}), newerArrival)
	if msg := state.Message(newerArrival); msg.CarParks == nil || len(msg.CarParks.FreeSpots) != 1 || msg.CarParks.FreeSpots[0].FreeSpots != 301 {
		t.Fatalf("newer good report did not restore car parks: %v", msg.CarParks)
	}
}

func TestFutureVehicleReportExpiresFromArrival(t *testing.T) {
	network := loadNetwork(t)
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)
	futureCheckAt := now.Add(maxReportAge)
	state := Apply(State{}, network, busReport(futureCheckAt, vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44}), now)

	if !state.LastMovement.StartsAt.Equal(now) {
		t.Fatalf("vehicle check starts at %v, want arrival time %v", state.LastMovement.StartsAt, now)
	}
	if want := now.Add(maxReportAge); !state.LastMovement.TrustedUntil.Equal(want) {
		t.Fatalf("vehicle trusted until %v, want %v", state.LastMovement.TrustedUntil, want)
	}
	if message := state.Message(now.Add(maxReportAge)); message.Vehicles != nil {
		t.Fatalf("vehicle report remained trusted after 60 seconds: %v", message.Vehicles)
	}
}

func TestEmptyAndUnknownAndStale(t *testing.T) {
	network := loadNetwork(t)
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)

	// Empty vehicle report -> items: []
	state := State{}
	state = Apply(state, network, busReport(now), now)
	msg := state.Message(now)
	if msg.Vehicles == nil || len(msg.Vehicles.Items) != 0 {
		t.Errorf("empty vehicle report should give items: [], got %v", msg.Vehicles)
	}
	if messageJSON := string(mustMarshal(t, msg)); !strings.Contains(messageJSON, `"items":[]`) {
		t.Errorf("empty vehicle report JSON lacks items: [], got %s", messageJSON)
	}

	// Unknown car park number -> freeSpots: []
	state = State{}
	state = Apply(state, network, carParkReport(now, false, carpark.CarPark{ID: 5, FreeSpots: mo.None[int]()}), now)
	msg = state.Message(now)
	if msg.CarParks == nil || len(msg.CarParks.FreeSpots) != 0 {
		t.Errorf("unknown number should give freeSpots: [], got %v", msg.CarParks)
	}
	if messageJSON := string(mustMarshal(t, msg)); !strings.Contains(messageJSON, `"freeSpots":[]`) {
		t.Errorf("unknown car park number JSON lacks freeSpots: [], got %s", messageJSON)
	}

	// Stale with older date stops numbers
	state = State{}
	oldDate := now.Add(-10 * time.Second)
	state = Apply(state, network, carParkReport(oldDate, true, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}), now)
	msg = state.Message(now)
	if msg.CarParks != nil {
		t.Errorf("stale report should omit carParks, got %v", msg.CarParks)
	}
	// But state should store the stale report
	if !state.LastCarPark.IsStale || !state.LastCarPark.UpdatedAt.IsZero() {
		t.Errorf("stale report should only mark the stored report stale, got %v", state.LastCarPark)
	}
}

func TestNextExpiry(t *testing.T) {
	network := loadNetwork(t)
	baseTime := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)

	state := State{}
	state = Apply(state, network, busReport(baseTime, vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44}), baseTime)
	// Car parks applied 30s later, so they expire 30s after vehicles
	carParkTime := baseTime.Add(30 * time.Second)
	state = Apply(state, network, carParkReport(carParkTime, false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}), carParkTime)

	next, hasNext := state.NextExpiry(baseTime)
	if !hasNext {
		t.Fatal("expected next expiry")
	}
	vehicleExpiry := state.LastMovement.TrustedUntil
	if !next.Equal(vehicleExpiry) {
		t.Errorf("expected vehicle expiry (earlier), got %v", next)
	}

	// Advance past vehicle expiry only
	now := baseTime.Add(61 * time.Second)
	next, hasNext = state.NextExpiry(now)
	if !hasNext {
		t.Fatal("expected next expiry")
	}
	carParkExpiry := carParkTime.Add(60 * time.Second).Truncate(time.Millisecond)
	if !next.Equal(carParkExpiry) {
		t.Errorf("expected car park expiry %v, got %v", carParkExpiry, next)
	}

	// Advance past car park expiry
	now = now.Add(31 * time.Second)
	next, hasNext = state.NextExpiry(now)
	if hasNext {
		t.Errorf("expected no next expiry, got %v", next)
	}
}

func TestFormatMillis(t *testing.T) {
	baseTime := time.Date(2026, 12, 15, 22, 18, 23, 0, time.FixedZone("UTC+1", 60*60))
	tests := []struct {
		name  string
		value time.Time
		want  string
	}{
		{"zero milliseconds", baseTime, "2026-12-15T21:18:23.000Z"},
		{"120 milliseconds", baseTime.Add(120 * time.Millisecond), "2026-12-15T21:18:23.120Z"},
		{"943.6 milliseconds", baseTime.Add(943600 * time.Microsecond), "2026-12-15T21:18:23.943Z"},
	}
	for _, testCase := range tests {
		t.Run(testCase.name, func(t *testing.T) {
			if got := formatMillis(testCase.value); got != testCase.want {
				t.Errorf("formatMillis() = %q, want %q", got, testCase.want)
			}
		})
	}
}

func TestFutureCarParkReportIsClamped(t *testing.T) {
	arrival := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)
	report := carParkReport(arrival.Add(30*time.Second), false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)})
	state := Apply(State{}, nil, report, arrival)

	message := state.Message(arrival)
	if message.CarParks == nil {
		t.Fatal("future car park report was not trusted after clamping")
	}
	got := message.CarParks.TrustedUntil
	want := formatMillis(arrival.Add(60 * time.Second))
	if got != want {
		t.Errorf("trustedUntil = %q, want %q", got, want)
	}
}

func TestCarParkMessageSortsByID(t *testing.T) {
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)
	report := carParkReport(now, false,
		carpark.CarPark{ID: 8, FreeSpots: mo.Some(8)},
		carpark.CarPark{ID: 2, FreeSpots: mo.Some(2)},
		carpark.CarPark{ID: 5, FreeSpots: mo.Some(5)},
	)
	state := Apply(State{}, nil, report, now)
	message := state.Message(now)
	if message.CarParks == nil || len(message.CarParks.FreeSpots) != 3 {
		t.Fatalf("expected three car parks, got %v", message.CarParks)
	}
	got := []int64{message.CarParks.FreeSpots[0].ID, message.CarParks.FreeSpots[1].ID, message.CarParks.FreeSpots[2].ID}
	want := []int64{2, 5, 8}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("car park IDs = %v, want %v", got, want)
	}
}

func loadNetwork(t *testing.T) *routes.Network {
	t.Helper()
	return routes.NewNetwork(generatedRoutes.Variants)
}

func busReport(checkedAt time.Time, rows ...vehicles.UpstreamVehicle) Report {
	return Report{Vehicles: &VehicleReport{CheckedAt: checkedAt, Rows: rows}}
}

func carParkReport(updatedAt time.Time, isStale bool, carParks ...carpark.CarPark) Report {
	return Report{CarParks: &carpark.Report{UpdatedAt: updatedAt, IsStale: isStale, CarParks: carParks}}
}

func mustMarshal(t *testing.T, value any) []byte {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatalf("marshal JSON: %v", err)
	}
	return data
}

func geoPosition(longitude, latitude float64) geo.Position {
	return geo.Position{Longitude: longitude, Latitude: latitude}
}
