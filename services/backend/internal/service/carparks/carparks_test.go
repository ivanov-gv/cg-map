package carparks

import (
	"testing"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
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
		if len(trustedFreeSpots.FreeSpots) != 2 {
			t.Fatalf("len(freeSpots) = %d, want 2", len(trustedFreeSpots.FreeSpots))
		}
		if trustedFreeSpots.FreeSpots[5] != 308 || trustedFreeSpots.FreeSpots[7] != 0 {
			t.Fatalf("freeSpots = %v", trustedFreeSpots.FreeSpots)
		}
		if _, exists := trustedFreeSpots.FreeSpots[6]; exists {
			t.Fatalf("unknown car park 6 must be left out: %v", trustedFreeSpots.FreeSpots)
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
		if trustedFreeSpots.FreeSpots == nil || len(trustedFreeSpots.FreeSpots) != 0 {
			t.Fatalf("freeSpots = %v, want empty map", trustedFreeSpots.FreeSpots)
		}
	})
}
