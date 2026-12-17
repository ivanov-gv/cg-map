// Package movement holds saved tracker states and published vehicle movement paths.
package movement

import (
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/samber/mo"
)

// Movement is read-only output whose position slices share memory with the saved state.
type Movement struct {
	StartsAt     time.Time       `json:"startsAt"`
	TrustedUntil time.Time       `json:"trustedUntil"`
	Vehicles     []MovingVehicle `json:"vehicles"`
}

// MovingVehicle is a vehicle with its second-by-second positions since the last report.
type MovingVehicle struct {
	ID        string           `json:"id"`
	Line      string           `json:"line"`
	Positions []MovingPosition `json:"positions"`
}

// MovingPosition is one second's position and direction.
type MovingPosition struct {
	Position         geo.Position       `json:"position"`
	DirectionDegrees mo.Option[float64] `json:"directionDegrees"`
}

// State is the saved movement tracker state. Its zero value is a fresh start.
// It contains the TrackerState plus per-vehicle movement history for position interpolation.
type State struct {
	TrackerState     TrackerState                    `json:"trackerState"`
	VehicleMovements map[string]VehicleMovementState `json:"vehicleMovements"`
}

// VehicleMovementState holds the movement history for a single vehicle.
type VehicleMovementState struct {
	LastReportedPosition geo.Position     `json:"lastReportedPosition"`
	Positions            []MovingPosition `json:"positions"`
}

// TrackerState is the saved identity tracker state. Its zero value is a fresh start.
type TrackerState struct {
	PreviousVehicles  []TrackedVehicleState `json:"previousVehicles"`
	PreviousCheckedAt time.Time             `json:"previousCheckedAt"`
	NextID            int                   `json:"nextId"`
}

// TrackedVehicleState is one remembered vehicle and its most recent sighting.
type TrackedVehicleState struct {
	ID             string       `json:"id"`
	Line           string       `json:"line"`
	MovementAnchor geo.Position `json:"movementAnchor"`
	LastSeenAt     time.Time    `json:"lastSeenAt"`
	// DirectionDegrees is clockwise from north. It is None while unknown; 0 means north.
	DirectionDegrees mo.Option[float64] `json:"directionDegrees"`
}
