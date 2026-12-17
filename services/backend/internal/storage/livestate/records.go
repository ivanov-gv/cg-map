package livestate

import (
	"time"

	"github.com/samber/mo"
)

// Record is the stored representation of shared live state.
type Record struct {
	Version int64 `json:"version"`
	State   State `json:"state"`
}

// State holds live state persisted by the storage layer.
type State struct {
	MovementState MovementState            `json:"movementState"`
	LastMovement  Movement                 `json:"lastMovement"`
	LastCarPark   mo.Option[CarParkReport] `json:"lastCarPark"`
}

// MovementState holds the saved identity tracker and per-vehicle movement history.
type MovementState struct {
	TrackerState     TrackerState                    `json:"trackerState"`
	VehicleMovements map[string]VehicleMovementState `json:"vehicleMovements"`
}

// TrackerState holds remembered vehicle identities and their last sightings.
type TrackerState struct {
	PreviousVehicles  []TrackedVehicleState `json:"previousVehicles"`
	PreviousCheckedAt time.Time             `json:"previousCheckedAt"`
	NextID            int                   `json:"nextId"`
}

// TrackedVehicleState holds one remembered vehicle and its most recent sighting.
type TrackedVehicleState struct {
	ID               string             `json:"id"`
	Line             string             `json:"line"`
	MovementAnchor   Position           `json:"movementAnchor"`
	LastSeenAt       time.Time          `json:"lastSeenAt"`
	DirectionDegrees mo.Option[float64] `json:"directionDegrees"`
}

// VehicleMovementState holds the movement history for one vehicle.
type VehicleMovementState struct {
	LastReportedPosition Position         `json:"lastReportedPosition"`
	Positions            []MovingPosition `json:"positions"`
}

// Movement holds the last published vehicle movement paths.
type Movement struct {
	StartsAt     time.Time       `json:"startsAt"`
	TrustedUntil time.Time       `json:"trustedUntil"`
	Vehicles     []MovingVehicle `json:"vehicles"`
}

// MovingVehicle holds a vehicle and its movement positions.
type MovingVehicle struct {
	ID        string           `json:"id"`
	Line      string           `json:"line"`
	Positions []MovingPosition `json:"positions"`
}

// MovingPosition holds one position and its optional direction.
type MovingPosition struct {
	Position         Position           `json:"position"`
	DirectionDegrees mo.Option[float64] `json:"directionDegrees"`
}

// Position is a WGS84 position in degrees.
type Position struct {
	Longitude float64 `json:"longitude"`
	Latitude  float64 `json:"latitude"`
}

// CarParkReport holds the last car park report.
type CarParkReport struct {
	UpdatedAt time.Time `json:"updatedAt"`
	IsStale   bool      `json:"isStale"`
	CarParks  []CarPark `json:"carParks"`
}

// CarPark holds a reported free-spot count and optional display metadata.
type CarPark struct {
	ID        int64               `json:"id"`
	FreeSpots mo.Option[int]      `json:"freeSpots"`
	Name      mo.Option[string]   `json:"name"`
	Position  mo.Option[Position] `json:"position"`
}
