// Package livestate maps live domain state to the JSON representation owned by storage.
package livestate

import (
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	"github.com/samber/mo"
)

// ToRecord maps saved live state to its storage representation.
func ToRecord(saved modelLive.Saved) Record {
	return Record{
		Version: saved.Version,
		State: State{
			MovementState: toMovementState(saved.State.MovementState),
			LastMovement:  toMovement(saved.State.LastMovement),
			LastCarPark:   mapOptionalValue(saved.State.LastCarPark, toCarParkReport),
		},
	}
}

// FromRecord maps a storage record to saved live state.
func FromRecord(record Record) modelLive.Saved {
	return modelLive.Saved{
		Version: record.Version,
		State: modelLive.State{
			MovementState: fromMovementState(record.State.MovementState),
			LastMovement:  fromMovement(record.State.LastMovement),
			LastCarPark:   mapOptionalValue(record.State.LastCarPark, fromCarParkReport),
		},
	}
}

func toMovementState(state movement.State) MovementState {
	vehicleMovements := make(map[string]VehicleMovementState, len(state.VehicleMovements))
	if state.VehicleMovements == nil {
		vehicleMovements = nil
	}
	for vehicleID, vehicleState := range state.VehicleMovements {
		vehicleMovements[vehicleID] = toVehicleMovementState(vehicleState)
	}
	return MovementState{
		TrackerState:     toTrackerState(state.TrackerState),
		VehicleMovements: vehicleMovements,
	}
}

func fromMovementState(state MovementState) movement.State {
	vehicleMovements := make(map[string]movement.VehicleMovementState, len(state.VehicleMovements))
	if state.VehicleMovements == nil {
		vehicleMovements = nil
	}
	for vehicleID, vehicleState := range state.VehicleMovements {
		vehicleMovements[vehicleID] = fromVehicleMovementState(vehicleState)
	}
	return movement.State{
		TrackerState:     fromTrackerState(state.TrackerState),
		VehicleMovements: vehicleMovements,
	}
}

func toTrackerState(state movement.TrackerState) TrackerState {
	previousVehicles := make([]TrackedVehicleState, 0, len(state.PreviousVehicles))
	if state.PreviousVehicles == nil {
		previousVehicles = nil
	}
	for _, vehicle := range state.PreviousVehicles {
		previousVehicles = append(previousVehicles, TrackedVehicleState{
			ID:               vehicle.ID,
			Line:             vehicle.Line,
			MovementAnchor:   toPosition(vehicle.MovementAnchor),
			LastSeenAt:       vehicle.LastSeenAt,
			DirectionDegrees: vehicle.DirectionDegrees,
		})
	}
	return TrackerState{
		PreviousVehicles:  previousVehicles,
		PreviousCheckedAt: state.PreviousCheckedAt,
		NextID:            state.NextID,
	}
}

func fromTrackerState(state TrackerState) movement.TrackerState {
	previousVehicles := make([]movement.TrackedVehicleState, 0, len(state.PreviousVehicles))
	if state.PreviousVehicles == nil {
		previousVehicles = nil
	}
	for _, vehicle := range state.PreviousVehicles {
		previousVehicles = append(previousVehicles, movement.TrackedVehicleState{
			ID:               vehicle.ID,
			Line:             vehicle.Line,
			MovementAnchor:   fromPosition(vehicle.MovementAnchor),
			LastSeenAt:       vehicle.LastSeenAt,
			DirectionDegrees: vehicle.DirectionDegrees,
		})
	}
	return movement.TrackerState{
		PreviousVehicles:  previousVehicles,
		PreviousCheckedAt: state.PreviousCheckedAt,
		NextID:            state.NextID,
	}
}

func toVehicleMovementState(state movement.VehicleMovementState) VehicleMovementState {
	return VehicleMovementState{
		LastReportedPosition: toPosition(state.LastReportedPosition),
		Positions:            toMovingPositions(state.Positions),
	}
}

func fromVehicleMovementState(state VehicleMovementState) movement.VehicleMovementState {
	return movement.VehicleMovementState{
		LastReportedPosition: fromPosition(state.LastReportedPosition),
		Positions:            fromMovingPositions(state.Positions),
	}
}

func toMovement(savedMovement movement.Movement) Movement {
	vehicles := make([]MovingVehicle, 0, len(savedMovement.Vehicles))
	if savedMovement.Vehicles == nil {
		vehicles = nil
	}
	for _, vehicle := range savedMovement.Vehicles {
		vehicles = append(vehicles, MovingVehicle{
			ID:        vehicle.ID,
			Line:      vehicle.Line,
			Positions: toMovingPositions(vehicle.Positions),
		})
	}
	return Movement{
		StartsAt:     savedMovement.StartsAt,
		TrustedUntil: savedMovement.TrustedUntil,
		Vehicles:     vehicles,
	}
}

func fromMovement(recordMovement Movement) movement.Movement {
	vehicles := make([]movement.MovingVehicle, 0, len(recordMovement.Vehicles))
	if recordMovement.Vehicles == nil {
		vehicles = nil
	}
	for _, vehicle := range recordMovement.Vehicles {
		vehicles = append(vehicles, movement.MovingVehicle{
			ID:        vehicle.ID,
			Line:      vehicle.Line,
			Positions: fromMovingPositions(vehicle.Positions),
		})
	}
	return movement.Movement{
		StartsAt:     recordMovement.StartsAt,
		TrustedUntil: recordMovement.TrustedUntil,
		Vehicles:     vehicles,
	}
}

func toMovingPositions(positions []movement.MovingPosition) []MovingPosition {
	recordPositions := make([]MovingPosition, 0, len(positions))
	if positions == nil {
		recordPositions = nil
	}
	for _, position := range positions {
		recordPositions = append(recordPositions, MovingPosition{
			Position:         toPosition(position.Position),
			DirectionDegrees: position.DirectionDegrees,
		})
	}
	return recordPositions
}

func fromMovingPositions(positions []MovingPosition) []movement.MovingPosition {
	modelPositions := make([]movement.MovingPosition, 0, len(positions))
	if positions == nil {
		modelPositions = nil
	}
	for _, position := range positions {
		modelPositions = append(modelPositions, movement.MovingPosition{
			Position:         fromPosition(position.Position),
			DirectionDegrees: position.DirectionDegrees,
		})
	}
	return modelPositions
}

func toPosition(position geo.Position) Position {
	return Position{Longitude: position.Longitude, Latitude: position.Latitude}
}

func fromPosition(position Position) geo.Position {
	return geo.Position{Longitude: position.Longitude, Latitude: position.Latitude}
}

func mapOptionalValue[From, To any](option mo.Option[From], mapValue func(From) To) mo.Option[To] {
	value, isPresent := option.Get()
	if !isPresent {
		return mo.None[To]()
	}
	return mo.Some(mapValue(value))
}

func toCarParkReport(report carpark.Report) CarParkReport {
	carParks := make([]CarPark, 0, len(report.CarParks))
	if report.CarParks == nil {
		carParks = nil
	}
	for _, carPark := range report.CarParks {
		carParks = append(carParks, toCarPark(carPark))
	}
	return CarParkReport{
		UpdatedAt: report.UpdatedAt,
		IsStale:   report.IsStale,
		CarParks:  carParks,
	}
}

func fromCarParkReport(report CarParkReport) carpark.Report {
	carParks := make([]carpark.CarPark, 0, len(report.CarParks))
	if report.CarParks == nil {
		carParks = nil
	}
	for _, carPark := range report.CarParks {
		carParks = append(carParks, fromCarPark(carPark))
	}
	return carpark.Report{
		UpdatedAt: report.UpdatedAt,
		IsStale:   report.IsStale,
		CarParks:  carParks,
	}
}

func toCarPark(carPark carpark.CarPark) CarPark {
	return CarPark{
		ID:        int64(carPark.ID),
		FreeSpots: carPark.FreeSpots,
		Name:      carPark.Name,
		Position:  mapOptionalValue(carPark.Position, toPosition),
	}
}

func fromCarPark(carPark CarPark) carpark.CarPark {
	return carpark.CarPark{
		ID:        carpark.ID(carPark.ID),
		FreeSpots: carPark.FreeSpots,
		Name:      carPark.Name,
		Position:  mapOptionalValue(carPark.Position, fromPosition),
	}
}
