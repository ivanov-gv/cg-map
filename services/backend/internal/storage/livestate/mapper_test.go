package livestate

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	"github.com/samber/mo"
)

func TestRecordJSONMatchesFixtureAndRoundTripsModel(t *testing.T) {
	checkedAt := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	bazarPosition := geo.Position{Longitude: 19.244735, Latitude: 42.448127}
	want := sampleSaved(checkedAt,
		carpark.CarPark{ID: 5, FreeSpots: mo.Some(308), Name: mo.Some("G4 - Bazar"), Position: mo.Some(bazarPosition)},
		carpark.CarPark{ID: 6, FreeSpots: mo.Some(0)},
	)
	record := ToRecord(want)
	fixture := readJSONFixture(t, "testdata/saved-state.json")
	var fixtureRecord Record
	if err := json.Unmarshal(fixture, &fixtureRecord); err != nil {
		t.Fatalf("decode saved state fixture: %v", err)
	}
	if !reflect.DeepEqual(fixtureRecord, record) {
		t.Fatalf("decoded saved state record = %#v, want %#v", fixtureRecord, record)
	}

	encoded, err := json.Marshal(record)
	if err != nil {
		t.Fatalf("encode saved state record: %v", err)
	}
	assertJSONFixture(t, fixture, encoded)

	var decodedRecord Record
	if err := json.Unmarshal(encoded, &decodedRecord); err != nil {
		t.Fatalf("decode saved state record: %v", err)
	}
	got := FromRecord(decodedRecord, want.Version)
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("model after record JSON round trip = %#v, want %#v", got, want)
	}
}

func TestRecordMapperPreservesNilCollections(t *testing.T) {
	want := modelLive.Saved{Version: 3}
	got := FromRecord(ToRecord(want), want.Version)
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("model after nil collection round trip = %#v, want %#v", got, want)
	}
}

func sampleSaved(checkedAt time.Time, carParks ...carpark.CarPark) modelLive.Saved {
	position := geo.Position{Longitude: 19.26, Latitude: 42.44}
	stationaryPosition := geo.Position{Longitude: 19.27, Latitude: 42.45}
	directionDegrees := mo.Some(90.0)
	movingPosition := movement.MovingPosition{Position: position, DirectionDegrees: directionDegrees}
	stationaryMovingPosition := movement.MovingPosition{Position: stationaryPosition}
	return modelLive.Saved{
		Version: 7,
		State: modelLive.State{
			MovementState: movement.State{
				TrackerState: movement.TrackerState{
					PreviousVehicles: []movement.TrackedVehicleState{
						{
							ID:               "1",
							Line:             "6A",
							MovementAnchor:   position,
							LastSeenAt:       checkedAt,
							DirectionDegrees: directionDegrees,
						},
						{
							ID:             "2",
							Line:           "6A",
							MovementAnchor: stationaryPosition,
							LastSeenAt:     checkedAt,
						},
					},
					PreviousCheckedAt: checkedAt,
					NextID:            3,
				},
				VehicleMovements: map[string]movement.VehicleMovementState{
					"1": {
						LastReportedPosition: position,
						Positions:            []movement.MovingPosition{movingPosition},
					},
					"2": {
						LastReportedPosition: stationaryPosition,
						Positions:            []movement.MovingPosition{stationaryMovingPosition},
					},
				},
			},
			LastMovement: movement.Movement{
				StartsAt:     checkedAt,
				TrustedUntil: checkedAt.Add(time.Minute),
				Vehicles: []movement.MovingVehicle{
					{ID: "1", Line: "6A", Positions: []movement.MovingPosition{movingPosition}},
					{ID: "2", Line: "6A", Positions: []movement.MovingPosition{stationaryMovingPosition}},
				},
			},
			LastCarPark: mo.Some(carpark.Report{
				UpdatedAt: checkedAt,
				CarParks:  carParks,
			}),
		},
	}
}

func readJSONFixture(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read fixture %s: %v", path, err)
	}
	return data
}

func assertJSONFixture(t *testing.T, fixture, encoded []byte) {
	t.Helper()
	var compactFixture bytes.Buffer
	if err := json.Compact(&compactFixture, fixture); err != nil {
		t.Fatalf("compact fixture: %v", err)
	}
	if !bytes.Equal(compactFixture.Bytes(), encoded) {
		t.Errorf("encoded JSON = %s, want fixture %s", encoded, compactFixture.Bytes())
	}
}
