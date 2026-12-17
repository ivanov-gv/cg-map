// Package carpark holds the shared car park report and trusted-count data.
package carpark

import (
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/samber/mo"
)

// ID identifies a car park.
type ID int64

// CarPark holds the reported free-spot count and optional display metadata for a car park.
type CarPark struct {
	ID ID `json:"id"`
	// FreeSpots is None when the provider does not know the number.
	FreeSpots mo.Option[int]          `json:"freeSpots"`
	Name      mo.Option[string]       `json:"name"`
	Position  mo.Option[geo.Position] `json:"position"`
}

// Report is one car park answer and its provider metadata.
type Report struct {
	// UpdatedAt is the provider's report time, not limited here. Whoever receives a report must not
	// store a time later than its arrival.
	UpdatedAt time.Time `json:"updatedAt"`
	IsStale   bool      `json:"isStale"`
	CarParks  []CarPark `json:"carParks"`
}

// TrustedCarPark holds the trusted free-spot count and optional display metadata of one car park.
type TrustedCarPark struct {
	FreeSpots int
	Name      mo.Option[string]
	Position  mo.Option[geo.Position]
}

// TrustedFreeSpots holds car parks callers may provide and the time they expire.
type TrustedFreeSpots struct {
	CarParks     map[ID]TrustedCarPark
	TrustedUntil time.Time
}
