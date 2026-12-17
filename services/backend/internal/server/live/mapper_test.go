package live

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	"github.com/samber/lo"
	"github.com/samber/mo"
)

func TestLiveMessageFixture(t *testing.T) {
	// tests/integration/contracts.test.mjs checks this fixture against contracts at HEAD.
	data, err := os.ReadFile("testdata/live-message.json")
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var fixture Message
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatalf("unmarshal fixture: %v", err)
	}
	sentAt, err := time.Parse(time.RFC3339Nano, fixture.SentAt)
	if err != nil {
		t.Fatalf("parse fixture sentAt %q: %v", fixture.SentAt, err)
	}

	snapshot := buildFixtureSnapshot(fixture)
	message := toMessage(snapshot, sentAt)

	var wantBuffer, gotBuffer bytes.Buffer
	if err := json.Compact(&wantBuffer, data); err != nil {
		t.Fatalf("compact fixture: %v", err)
	}
	if err := json.Compact(&gotBuffer, mustMarshalMessage(t, message)); err != nil {
		t.Fatalf("compact message: %v", err)
	}
	if wantBuffer.String() != gotBuffer.String() {
		t.Errorf("fixture mismatch:\nwant: %s\ngot:  %s", wantBuffer.String(), gotBuffer.String())
	}
}

func buildFixtureSnapshot(fixture Message) modelLive.Snapshot {
	startsAt, _ := time.Parse(time.RFC3339Nano, fixture.Vehicles.StartsAt)
	vehiclesTrustedUntil, _ := time.Parse(time.RFC3339Nano, fixture.Vehicles.TrustedUntil)
	carParksTrustedUntil, _ := time.Parse(time.RFC3339Nano, fixture.CarParks.TrustedUntil)

	trustedMovement := movement.Movement{
		StartsAt:     startsAt,
		TrustedUntil: vehiclesTrustedUntil,
		Vehicles: []movement.MovingVehicle{
			{
				ID:   "17",
				Line: "6A",
				Positions: []movement.MovingPosition{
					{Position: geo.Position{Longitude: 19.26, Latitude: 42.44}, DirectionDegrees: mo.None[float64]()},
				},
			},
			{
				ID:   "18",
				Line: "15|7",
				Positions: []movement.MovingPosition{
					{Position: geo.Position{Longitude: 19.26, Latitude: 42.44}, DirectionDegrees: mo.Some(90.0)},
					{Position: geo.Position{Longitude: 19.2601, Latitude: 42.44}, DirectionDegrees: mo.Some(90.0)},
					{Position: geo.Position{Longitude: 19.2601, Latitude: 42.4401}, DirectionDegrees: mo.Some(0.0)},
				},
			},
		},
	}

	trustedCarParks := carpark.TrustedFreeSpots{
		TrustedUntil: carParksTrustedUntil,
		FreeSpots: map[carpark.ID]int{
			5: 308,
			6: 0,
		},
	}

	return modelLive.Snapshot{
		Vehicles: mo.Some(trustedMovement),
		CarParks: mo.Some(trustedCarParks),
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

func TestCarParkMessageSortsByIDAndKeepsEmptyArrays(t *testing.T) {
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)
	snapshot := modelLive.Snapshot{
		Vehicles: mo.Some(movement.Movement{
			StartsAt:     now,
			TrustedUntil: now.Add(time.Minute),
		}),
		CarParks: mo.Some(carpark.TrustedFreeSpots{
			TrustedUntil: now.Add(time.Minute),
			FreeSpots: map[carpark.ID]int{
				8: 8,
				2: 2,
				5: 5,
			},
		}),
	}
	message := toMessage(snapshot, now)
	if message.CarParks == nil || len(message.CarParks.FreeSpots) != 3 {
		t.Fatalf("expected three car parks, got %+v", message.CarParks)
	}
	gotIDs := lo.Map(message.CarParks.FreeSpots, func(entry CarParkFreeSpots, _ int) int64 {
		return entry.ID
	})
	wantIDs := []int64{2, 5, 8}
	if !reflect.DeepEqual(gotIDs, wantIDs) {
		t.Errorf("car park IDs = %v, want %v", gotIDs, wantIDs)
	}
	if messageJSON := string(mustMarshalMessage(t, message)); !strings.Contains(messageJSON, `"items":[]`) {
		t.Errorf("empty vehicle items JSON lacks items: [], got %s", messageJSON)
	}

	emptyCarParksMessage := toMessage(modelLive.Snapshot{
		CarParks: mo.Some(carpark.TrustedFreeSpots{
			TrustedUntil: now.Add(time.Minute),
			FreeSpots:    map[carpark.ID]int{},
		}),
	}, now)
	if messageJSON := string(mustMarshalMessage(t, emptyCarParksMessage)); !strings.Contains(messageJSON, `"freeSpots":[]`) {
		t.Errorf("empty car parks JSON lacks freeSpots: [], got %s", messageJSON)
	}

	movingPosition := movement.MovingPosition{Position: geo.Position{Longitude: 19.2601237, Latitude: 42.44}}
	movingVehicle := movement.MovingVehicle{Positions: []movement.MovingPosition{movingPosition}}
	coordinateMessage := toMessage(modelLive.Snapshot{
		Vehicles: mo.Some(movement.Movement{Vehicles: []movement.MovingVehicle{movingVehicle}}),
	}, now)
	vehicle, hasVehicle := lo.First(coordinateMessage.Vehicles.Items)
	position, hasPosition := lo.First(vehicle.Positions)
	longitude, hasLongitude := lo.First(position[:])
	if !hasVehicle || !hasPosition || !hasLongitude || longitude != 19.260124 {
		t.Errorf("rounded longitude = %v, want 19.260124", longitude)
	}
}

func mustMarshalMessage(t *testing.T, value any) []byte {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatalf("marshal JSON: %v", err)
	}
	return data
}
