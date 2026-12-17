package carparks

import (
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/samber/mo"
)

func TestServiceTrustedFreeSpotsTrust(t *testing.T) {
	updatedAt := time.Date(2026, 12, 15, 21, 18, 23, 0, time.UTC)
	service := NewService()
	tests := []struct {
		name             string
		report           carpark.Report
		now              time.Time
		wantIsTrusted    bool
		wantTrustedUntil time.Time
	}{
		{
			name:             "trusted within 60 seconds",
			report:           carpark.Report{UpdatedAt: updatedAt, IsStale: false},
			now:              updatedAt.Add(30 * time.Second),
			wantIsTrusted:    true,
			wantTrustedUntil: updatedAt.Add(time.Minute),
		},
		{
			name:             "trusted at exact 60 second boundary",
			report:           carpark.Report{UpdatedAt: updatedAt, IsStale: false},
			now:              updatedAt.Add(60 * time.Second),
			wantIsTrusted:    true,
			wantTrustedUntil: updatedAt.Add(time.Minute),
		},
		{
			name:             "not trusted just after 60 seconds",
			report:           carpark.Report{UpdatedAt: updatedAt, IsStale: false},
			now:              updatedAt.Add(60*time.Second + time.Millisecond),
			wantIsTrusted:    false,
			wantTrustedUntil: time.Time{},
		},
		{
			name:             "stale report is not trusted",
			report:           carpark.Report{UpdatedAt: updatedAt, IsStale: true},
			now:              updatedAt.Add(10 * time.Second),
			wantIsTrusted:    false,
			wantTrustedUntil: time.Time{},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			trustedFreeSpots, isTrusted := service.TrustedFreeSpots(test.report, test.now).Get()
			if isTrusted != test.wantIsTrusted {
				t.Fatalf("isTrusted = %v, want %v", isTrusted, test.wantIsTrusted)
			}
			if !trustedFreeSpots.TrustedUntil.Equal(test.wantTrustedUntil) {
				t.Fatalf("trustedUntil = %v, want %v", trustedFreeSpots.TrustedUntil, test.wantTrustedUntil)
			}
		})
	}
}

func TestServiceTrustedFreeSpotsValues(t *testing.T) {
	updatedAt := time.Date(2026, 12, 15, 21, 18, 23, 0, time.UTC)
	now := updatedAt.Add(10 * time.Second)
	service := NewService()

	t.Run("unknown numbers are left out", func(t *testing.T) {
		report := carpark.Report{
			UpdatedAt: updatedAt,
			CarParks: []carpark.CarPark{
				{ID: 5, FreeSpots: mo.Some(308)},
				{ID: 6, FreeSpots: mo.None[int]()},
				{ID: 7, FreeSpots: mo.Some(0)},
			},
		}
		trustedFreeSpots, isTrusted := service.TrustedFreeSpots(report, now).Get()
		if !isTrusted {
			t.Fatal("report should be trusted")
		}
		if len(trustedFreeSpots.CarParks) != 2 {
			t.Fatalf("len(carParks) = %d, want 2", len(trustedFreeSpots.CarParks))
		}
		if trustedFreeSpots.CarParks[5].FreeSpots != 308 || trustedFreeSpots.CarParks[7].FreeSpots != 0 {
			t.Fatalf("carParks = %v", trustedFreeSpots.CarParks)
		}
		if _, exists := trustedFreeSpots.CarParks[6]; exists {
			t.Fatalf("unknown car park 6 must be left out: %v", trustedFreeSpots.CarParks)
		}
	})

	t.Run("empty map when trusted with no known counts", func(t *testing.T) {
		report := carpark.Report{
			UpdatedAt: updatedAt,
			CarParks:  []carpark.CarPark{{ID: 1, FreeSpots: mo.None[int]()}},
		}
		trustedFreeSpots, isTrusted := service.TrustedFreeSpots(report, now).Get()
		if !isTrusted {
			t.Fatal("report should be trusted")
		}
		if trustedFreeSpots.CarParks == nil || len(trustedFreeSpots.CarParks) != 0 {
			t.Fatalf("carParks = %v, want empty map", trustedFreeSpots.CarParks)
		}
	})
}

func TestServiceTrustedFreeSpotsFiltersNameAndPositionIndependently(t *testing.T) {
	updatedAt := time.Date(2026, 12, 15, 21, 18, 23, 0, time.UTC)
	now := updatedAt.Add(10 * time.Second)
	service := NewService()

	for _, testCase := range append(trustedNameMetadataCases(), trustedRegionMetadataCases()...) {
		t.Run(testCase.name, func(t *testing.T) {
			report := carpark.Report{UpdatedAt: updatedAt, CarParks: []carpark.CarPark{testCase.reported}}
			trustedFreeSpots, isTrusted := service.TrustedFreeSpots(report, now).Get()
			if !isTrusted {
				t.Fatal("report should be trusted")
			}
			got, exists := trustedFreeSpots.CarParks[testCase.reported.ID]
			if !exists || !reflect.DeepEqual(got, testCase.want) {
				t.Fatalf("trusted car park = %#v (exists=%t), want %#v", got, exists, testCase.want)
			}
		})
	}
}

type trustedMetadataCase struct {
	name     string
	reported carpark.CarPark
	want     carpark.TrustedCarPark
}

func trustedNameMetadataCases() []trustedMetadataCase {
	bazarPosition := geo.Position{Longitude: 19.244735, Latitude: 42.448127}
	name100Runes := strings.Repeat("č", 100)
	name101Runes := strings.Repeat("č", 101)
	return []trustedMetadataCase{
		{
			name:     "100 non-Latin characters kept",
			reported: carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some(name100Runes), Position: mo.Some(bazarPosition)},
			want:     carpark.TrustedCarPark{FreeSpots: 306, Name: mo.Some(name100Runes), Position: mo.Some(bazarPosition)},
		},
		{
			name:     "101 non-Latin characters dropped while count and position stay",
			reported: carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some(name101Runes), Position: mo.Some(bazarPosition)},
			want:     carpark.TrustedCarPark{FreeSpots: 306, Position: mo.Some(bazarPosition)},
		},
		{
			name:     "empty name dropped while count and position stay",
			reported: carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some(""), Position: mo.Some(bazarPosition)},
			want:     carpark.TrustedCarPark{FreeSpots: 306, Position: mo.Some(bazarPosition)},
		},
	}
}

func trustedRegionMetadataCases() []trustedMetadataCase {
	westEdge := geo.Position{Longitude: 17.8, Latitude: 42.44}
	eastEdge := geo.Position{Longitude: 21.0, Latitude: 42.44}
	southEdge := geo.Position{Longitude: 19.24, Latitude: 41.3}
	northEdge := geo.Position{Longitude: 19.24, Latitude: 44.1}
	return []trustedMetadataCase{
		{
			name:     "west region edge kept",
			reported: carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some("G4 - Bazar"), Position: mo.Some(westEdge)},
			want:     carpark.TrustedCarPark{FreeSpots: 306, Name: mo.Some("G4 - Bazar"), Position: mo.Some(westEdge)},
		},
		{
			name:     "east region edge kept",
			reported: carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some("G4 - Bazar"), Position: mo.Some(eastEdge)},
			want:     carpark.TrustedCarPark{FreeSpots: 306, Name: mo.Some("G4 - Bazar"), Position: mo.Some(eastEdge)},
		},
		{
			name:     "south region edge kept",
			reported: carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some("G4 - Bazar"), Position: mo.Some(southEdge)},
			want:     carpark.TrustedCarPark{FreeSpots: 306, Name: mo.Some("G4 - Bazar"), Position: mo.Some(southEdge)},
		},
		{
			name:     "north region edge kept",
			reported: carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some("G4 - Bazar"), Position: mo.Some(northEdge)},
			want:     carpark.TrustedCarPark{FreeSpots: 306, Name: mo.Some("G4 - Bazar"), Position: mo.Some(northEdge)},
		},
		{
			name:     "west of region dropped while count and name stay",
			reported: carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some("G4 - Bazar"), Position: mo.Some(geo.Position{Longitude: 17.799999, Latitude: 42.44})},
			want:     carpark.TrustedCarPark{FreeSpots: 306, Name: mo.Some("G4 - Bazar")},
		},
		{
			name:     "east of region dropped while count and name stay",
			reported: carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some("G4 - Bazar"), Position: mo.Some(geo.Position{Longitude: 21.000001, Latitude: 42.44})},
			want:     carpark.TrustedCarPark{FreeSpots: 306, Name: mo.Some("G4 - Bazar")},
		},
		{
			name:     "south of region dropped while count and name stay",
			reported: carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some("G4 - Bazar"), Position: mo.Some(geo.Position{Longitude: 19.24, Latitude: 41.299999})},
			want:     carpark.TrustedCarPark{FreeSpots: 306, Name: mo.Some("G4 - Bazar")},
		},
		{
			name:     "north of region dropped while count and name stay",
			reported: carpark.CarPark{ID: 5, FreeSpots: mo.Some(306), Name: mo.Some("G4 - Bazar"), Position: mo.Some(geo.Position{Longitude: 19.24, Latitude: 44.100001})},
			want:     carpark.TrustedCarPark{FreeSpots: 306, Name: mo.Some("G4 - Bazar")},
		},
	}
}
