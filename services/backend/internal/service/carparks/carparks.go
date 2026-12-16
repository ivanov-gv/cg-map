// Package carparks decides which reported car park counts a person can trust.
package carparks

import (
	"time"

	"github.com/samber/mo"
)

// maxTrustedAge is how long a car park count stays trusted after its observation time.
// The Backend wiki page ("Only data a person can trust") sets this limit.
const maxTrustedAge = 60 * time.Second

// Place is display metadata for a car park.
type Place struct {
	Name      string
	Longitude float64
	Latitude  float64
}

// CarPark is one public parking lot and its reported free-spot count.
type CarPark struct {
	ID int64
	// FreeSpots is the number of free spots, or nil when ePodgorica does not know it.
	FreeSpots *int
	Place     mo.Option[Place]
}

// Report is one car park answer from ePodgorica.
type Report struct {
	// UpdatedAt is when ePodgorica observed the car parks. Whoever receives a report must not
	// store a time later than the moment it arrived (issue #835 does that in one place, for
	// every source).
	UpdatedAt time.Time
	IsStale   bool
	CarParks  []CarPark
}

// FreeSpots returns the trusted free-spot counts keyed by car park id. A count is trusted only
// when the report is not stale and its observation time is no more than maxTrustedAge before now.
// Unknown counts are left out. An empty map with isTrusted true is valid.
func (r Report) FreeSpots(now time.Time) (freeSpots map[int64]int, trustedUntil time.Time, isTrusted bool) {
	trustedUntil = r.UpdatedAt.Add(maxTrustedAge)
	reportIsTooOld := now.After(trustedUntil)
	if r.IsStale || reportIsTooOld {
		return map[int64]int{}, time.Time{}, false
	}

	freeSpots = make(map[int64]int, len(r.CarParks))
	for _, carPark := range r.CarParks {
		if carPark.FreeSpots == nil {
			continue
		}
		freeSpots[carPark.ID] = *carPark.FreeSpots
	}
	return freeSpots, trustedUntil, true
}
