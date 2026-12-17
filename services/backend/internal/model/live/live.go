// Package live holds pure domain data for live vehicle and car park reports, saved state, and trusted snapshots.
package live

import (
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	"github.com/samber/mo"
)

// UpstreamVehicle is one raw upstream vehicle row before normalization.
//
// Sources map upstream fields directly and do not filter: a missing or non-string route becomes
// "", and a missing or non-numeric coordinate becomes math.NaN(). Normalize discards such rows,
// as relay.mjs does.
type UpstreamVehicle struct {
	Route     string  `json:"route"`
	Longitude float64 `json:"longitude"`
	Latitude  float64 `json:"latitude"`
}

// VehicleReport is one vehicle feed check from the upstream.
type VehicleReport struct {
	CheckedAt time.Time         `json:"checkedAt"`
	Rows      []UpstreamVehicle `json:"rows"`
}

// Report combines the vehicle and car park parts of an upstream check. An absent part means it was not read.
type Report struct {
	Vehicles mo.Option[VehicleReport]  `json:"vehicles"`
	CarParks mo.Option[carpark.Report] `json:"carParks"`
}

// State is the complete live state that survives a JSON round trip.
type State struct {
	MovementState movement.State            `json:"movementState"`
	LastMovement  movement.Movement         `json:"lastMovement"`
	LastCarPark   mo.Option[carpark.Report] `json:"lastCarPark"`
}

// Saved is shared live state; each update increments Version once.
type Saved struct {
	Version int64 `json:"version"`
	State   State `json:"state"`
}

// Snapshot holds the live parts of state that viewers may currently trust.
type Snapshot struct {
	Vehicles mo.Option[movement.Movement]
	CarParks mo.Option[carpark.TrustedFreeSpots]
}
