package live

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	"github.com/samber/mo"
)

func TestReportJSONMatchesFixtureAndReadsPreviousNames(t *testing.T) {
	checkedAt := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	want := Report{
		Vehicles: mo.Some(VehicleReport{
			CheckedAt: checkedAt,
			Rows:      []UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
		}),
		CarParks: mo.Some(carpark.Report{
			UpdatedAt: checkedAt,
			CarParks:  []carpark.CarPark{{ID: 5, FreeSpots: mo.Some(308)}},
		}),
	}
	fixture := readJSONFixture(t, "testdata/report.json")
	var got Report
	if err := json.Unmarshal(fixture, &got); err != nil {
		t.Fatalf("decode report fixture: %v", err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("decoded report = %#v, want %#v", got, want)
	}
	encoded, err := json.Marshal(want)
	if err != nil {
		t.Fatalf("encode report: %v", err)
	}
	assertJSONFixture(t, fixture, encoded)

	previousNames := []byte(`{"Vehicles":{"CheckedAt":"2026-12-16T00:00:00Z","Rows":[{"Route":"6A","Longitude":19.26,"Latitude":42.44}]},"CarParks":{"UpdatedAt":"2026-12-16T00:00:00Z","IsStale":false,"CarParks":[{"ID":5,"FreeSpots":308}]}}`)
	var previousReport Report
	if err := json.Unmarshal(previousNames, &previousReport); err != nil {
		t.Fatalf("decode report with previous field names: %v", err)
	}
	if !reflect.DeepEqual(previousReport, want) {
		t.Errorf("report with previous field names = %#v, want %#v", previousReport, want)
	}
}

func TestSavedJSONMatchesFixture(t *testing.T) {
	checkedAt := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	position := geo.Position{Longitude: 19.26, Latitude: 42.44}
	directionDegrees := mo.Some(90.0)
	movingPosition := movement.MovingPosition{Position: position, DirectionDegrees: directionDegrees}
	want := Saved{
		Version: 7,
		State: State{
			MovementState: movement.State{
				TrackerState: movement.TrackerState{
					PreviousVehicles: []movement.TrackedVehicleState{{
						ID:               "1",
						Line:             "6A",
						MovementAnchor:   position,
						LastSeenAt:       checkedAt,
						DirectionDegrees: directionDegrees,
					}},
					PreviousCheckedAt: checkedAt,
					NextID:            2,
				},
				VehicleMovements: map[string]movement.VehicleMovementState{
					"1": {
						LastReportedPosition: position,
						Positions:            []movement.MovingPosition{movingPosition},
					},
				},
			},
			LastMovement: movement.Movement{
				StartsAt:     checkedAt,
				TrustedUntil: checkedAt.Add(time.Minute),
				Vehicles: []movement.MovingVehicle{{
					ID:        "1",
					Line:      "6A",
					Positions: []movement.MovingPosition{movingPosition},
				}},
			},
			LastCarPark: mo.Some(carpark.Report{
				UpdatedAt: checkedAt,
				CarParks:  []carpark.CarPark{{ID: 5, FreeSpots: mo.Some(308)}},
			}),
		},
	}
	fixture := readJSONFixture(t, "testdata/saved-state.json")
	var got Saved
	if err := json.Unmarshal(fixture, &got); err != nil {
		t.Fatalf("decode saved state fixture: %v", err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("decoded saved state = %#v, want %#v", got, want)
	}
	encoded, err := json.Marshal(want)
	if err != nil {
		t.Fatalf("encode saved state: %v", err)
	}
	assertJSONFixture(t, fixture, encoded)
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
