// Package carpark holds the shared car park report and trusted-count data.
package carpark

import (
	"time"

	"github.com/samber/mo"
)

// ID identifies a car park.
type ID int64

// CarPark holds the known free-spot count for a car park.
type CarPark struct {
	ID ID `json:"id"`
	// FreeSpots is None when the provider does not know the number.
	FreeSpots mo.Option[int] `json:"freeSpots"`
}

// Report is one car park answer and its provider metadata.
type Report struct {
	// UpdatedAt is the provider's report time, not limited here. Whoever receives a report must not
	// store a time later than its arrival.
	UpdatedAt time.Time `json:"updatedAt"`
	IsStale   bool      `json:"isStale"`
	CarParks  []CarPark `json:"carParks"`
}

// TrustedFreeSpots holds counts callers may provide and the time they expire.
type TrustedFreeSpots struct {
	FreeSpots    map[ID]int
	TrustedUntil time.Time
}
