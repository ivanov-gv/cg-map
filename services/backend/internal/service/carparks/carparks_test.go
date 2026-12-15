package carparks

import (
	"testing"
	"time"
)

func intPointer(value int) *int {
	return &value
}

func TestReportFreeSpotsTrust(t *testing.T) {
	updatedAt := time.Date(2026, 12, 15, 21, 18, 23, 0, time.UTC)
	tests := []struct {
		name             string
		report           Report
		now              time.Time
		wantIsTrusted    bool
		wantTrustedUntil time.Time
	}{
		{
			name:             "trusted within 60 seconds",
			report:           Report{UpdatedAt: updatedAt, IsStale: false},
			now:              updatedAt.Add(30 * time.Second),
			wantIsTrusted:    true,
			wantTrustedUntil: updatedAt.Add(maxTrustedAge),
		},
		{
			name:             "trusted at exact 60 second boundary",
			report:           Report{UpdatedAt: updatedAt, IsStale: false},
			now:              updatedAt.Add(60 * time.Second),
			wantIsTrusted:    true,
			wantTrustedUntil: updatedAt.Add(maxTrustedAge),
		},
		{
			name:             "not trusted just after 60 seconds",
			report:           Report{UpdatedAt: updatedAt, IsStale: false},
			now:              updatedAt.Add(60*time.Second + time.Millisecond),
			wantIsTrusted:    false,
			wantTrustedUntil: time.Time{},
		},
		{
			name:             "stale report is not trusted",
			report:           Report{UpdatedAt: updatedAt, IsStale: true},
			now:              updatedAt.Add(10 * time.Second),
			wantIsTrusted:    false,
			wantTrustedUntil: time.Time{},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			_, trustedUntil, isTrusted := test.report.FreeSpots(test.now)
			if isTrusted != test.wantIsTrusted {
				t.Fatalf("isTrusted = %v, want %v", isTrusted, test.wantIsTrusted)
			}
			if !trustedUntil.Equal(test.wantTrustedUntil) {
				t.Fatalf("trustedUntil = %v, want %v", trustedUntil, test.wantTrustedUntil)
			}
		})
	}
}

func TestReportFreeSpotsValues(t *testing.T) {
	updatedAt := time.Date(2026, 12, 15, 21, 18, 23, 0, time.UTC)
	now := updatedAt.Add(10 * time.Second)

	t.Run("unknown numbers are left out", func(t *testing.T) {
		report := Report{
			UpdatedAt: updatedAt,
			CarParks: []CarPark{
				{ID: 5, FreeSpots: intPointer(308)},
				{ID: 6, FreeSpots: nil},
				{ID: 7, FreeSpots: intPointer(0)},
			},
		}
		freeSpots, _, isTrusted := report.FreeSpots(now)
		if !isTrusted {
			t.Fatal("report should be trusted")
		}
		if len(freeSpots) != 2 {
			t.Fatalf("len(freeSpots) = %d, want 2", len(freeSpots))
		}
		if freeSpots[5] != 308 || freeSpots[7] != 0 {
			t.Fatalf("freeSpots = %v", freeSpots)
		}
		if _, exists := freeSpots[6]; exists {
			t.Fatalf("unknown car park 6 must be left out: %v", freeSpots)
		}
	})

	t.Run("empty map when trusted with no known counts", func(t *testing.T) {
		report := Report{
			UpdatedAt: updatedAt,
			CarParks:  []CarPark{{ID: 1, FreeSpots: nil}},
		}
		freeSpots, _, isTrusted := report.FreeSpots(now)
		if !isTrusted {
			t.Fatal("report should be trusted")
		}
		if freeSpots == nil || len(freeSpots) != 0 {
			t.Fatalf("freeSpots = %v, want empty map", freeSpots)
		}
	})
}
