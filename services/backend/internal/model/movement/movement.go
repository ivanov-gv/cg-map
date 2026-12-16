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

// MovementState is the saved movement tracker state. Its zero value is a fresh start.
// It contains the TrackerState plus per-bus movement history for position interpolation.
type MovementState struct { //nolint:revive // distinguishes MovementTracker state from TrackerState
	TrackerState TrackerState                `json:"trackerState"`
	BusMovements map[string]BusMovementState `json:"busMovements"`
}

// BusMovementState holds the movement history for a single bus.
type BusMovementState struct {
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
	Route          string       `json:"route"`
	MovementAnchor geo.Position `json:"movementAnchor"`
	LastSeenAt     time.Time    `json:"lastSeenAt"`
	// Direction is in degrees clockwise from north. It is None while unknown; 0 means north.
	Direction mo.Option[float64] `json:"direction"`
}
