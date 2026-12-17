// Package movement holds saved tracker states and published vehicle movement paths.
package movement

import (
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/samber/mo"
)

// Movement is read-only output whose position slices share memory with the saved state.
type Movement struct {
	StartsAt     time.Time
	TrustedUntil time.Time
	Vehicles     []MovingVehicle
}

// MovingVehicle is a vehicle with its second-by-second positions since the last report.
type MovingVehicle struct {
	ID        string
	Line      string
	Positions []MovingPosition
}

// MovingPosition is one second's position and direction.
type MovingPosition struct {
	Position         geo.Position
	DirectionDegrees mo.Option[float64]
}

// State is the saved movement tracker state. Its zero value is a fresh start.
// It contains the TrackerState plus per-vehicle movement history for position interpolation.
type State struct {
	TrackerState     TrackerState
	VehicleMovements map[string]VehicleMovementState
}

// VehicleMovementState holds the movement history for a single vehicle.
type VehicleMovementState struct {
	LastReportedPosition geo.Position
	Positions            []MovingPosition
}

// TrackerState is the saved identity tracker state. Its zero value is a fresh start.
type TrackerState struct {
	PreviousVehicles  []TrackedVehicleState
	PreviousCheckedAt time.Time
	NextID            int
}

// TrackedVehicleState is one remembered vehicle and its most recent sighting.
type TrackedVehicleState struct {
	ID             string
	Line           string
	MovementAnchor geo.Position
	LastSeenAt     time.Time
	// DirectionDegrees is clockwise from north. It is None while unknown; 0 means north.
	DirectionDegrees mo.Option[float64]
}
