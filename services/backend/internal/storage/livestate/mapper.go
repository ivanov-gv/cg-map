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
		State: State{
			MovementState: toMovementState(saved.State.MovementState),
			LastMovement:  toMovement(saved.State.LastMovement),
			LastCarPark:   mapOptionalValue(saved.State.LastCarPark, toCarParkReport),
		},
	}
}

// FromRecord maps a storage record and its separate version to saved live state.
func FromRecord(record Record, version int64) modelLive.Saved {
	return modelLive.Saved{
		Version: version,
		State: modelLive.State{
			MovementState: fromMovementState(record.State.MovementState),
			LastMovement:  fromMovement(record.State.LastMovement),
			LastCarPark:   mapOptionalValue(record.State.LastCarPark, fromCarParkReport),
		},
	}
}

func toMovementState(state movement.State) MovementState {
	var vehicleMovements map[string]VehicleMovementState
	if state.VehicleMovements != nil {
		vehicleMovements = make(map[string]VehicleMovementState, len(state.VehicleMovements))
		for vehicleID, vehicleState := range state.VehicleMovements {
			vehicleMovements[vehicleID] = toVehicleMovementState(vehicleState)
		}
	}
	return MovementState{
		TrackerState:     toTrackerState(state.TrackerState),
		VehicleMovements: vehicleMovements,
	}
}

func fromMovementState(state MovementState) movement.State {
	var vehicleMovements map[string]movement.VehicleMovementState
	if state.VehicleMovements != nil {
		vehicleMovements = make(map[string]movement.VehicleMovementState, len(state.VehicleMovements))
		for vehicleID, vehicleState := range state.VehicleMovements {
			vehicleMovements[vehicleID] = fromVehicleMovementState(vehicleState)
		}
	}
	return movement.State{
		TrackerState:     fromTrackerState(state.TrackerState),
		VehicleMovements: vehicleMovements,
	}
}

func toTrackerState(state movement.TrackerState) TrackerState {
	return TrackerState{
		PreviousVehicles: mapSlice(state.PreviousVehicles, func(vehicle movement.TrackedVehicleState) TrackedVehicleState {
			return TrackedVehicleState{
				ID:               vehicle.ID,
				Line:             vehicle.Line,
				MovementAnchor:   toPosition(vehicle.MovementAnchor),
				LastSeenAt:       vehicle.LastSeenAt,
				DirectionDegrees: vehicle.DirectionDegrees,
			}
		}),
		PreviousCheckedAt: state.PreviousCheckedAt,
		NextID:            state.NextID,
	}
}

func fromTrackerState(state TrackerState) movement.TrackerState {
	return movement.TrackerState{
		PreviousVehicles: mapSlice(state.PreviousVehicles, func(vehicle TrackedVehicleState) movement.TrackedVehicleState {
			return movement.TrackedVehicleState{
				ID:               vehicle.ID,
				Line:             vehicle.Line,
				MovementAnchor:   fromPosition(vehicle.MovementAnchor),
				LastSeenAt:       vehicle.LastSeenAt,
				DirectionDegrees: vehicle.DirectionDegrees,
			}
		}),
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
	return Movement{
		StartsAt:     savedMovement.StartsAt,
		TrustedUntil: savedMovement.TrustedUntil,
		Vehicles: mapSlice(savedMovement.Vehicles, func(vehicle movement.MovingVehicle) MovingVehicle {
			return MovingVehicle{
				ID:        vehicle.ID,
				Line:      vehicle.Line,
				Positions: toMovingPositions(vehicle.Positions),
			}
		}),
	}
}

func fromMovement(recordMovement Movement) movement.Movement {
	return movement.Movement{
		StartsAt:     recordMovement.StartsAt,
		TrustedUntil: recordMovement.TrustedUntil,
		Vehicles: mapSlice(recordMovement.Vehicles, func(vehicle MovingVehicle) movement.MovingVehicle {
			return movement.MovingVehicle{
				ID:        vehicle.ID,
				Line:      vehicle.Line,
				Positions: fromMovingPositions(vehicle.Positions),
			}
		}),
	}
}

func toMovingPositions(positions []movement.MovingPosition) []MovingPosition {
	return mapSlice(positions, func(position movement.MovingPosition) MovingPosition {
		return MovingPosition{
			Position:         toPosition(position.Position),
			DirectionDegrees: position.DirectionDegrees,
		}
	})
}

func fromMovingPositions(positions []MovingPosition) []movement.MovingPosition {
	return mapSlice(positions, func(position MovingPosition) movement.MovingPosition {
		return movement.MovingPosition{
			Position:         fromPosition(position.Position),
			DirectionDegrees: position.DirectionDegrees,
		}
	})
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

// mapSlice preserves nil slices while converting each value.
func mapSlice[From, To any](values []From, mapValue func(From) To) []To {
	if values == nil {
		return nil
	}
	converted := make([]To, 0, len(values))
	for _, value := range values {
		converted = append(converted, mapValue(value))
	}
	return converted
}

func toCarParkReport(report carpark.Report) CarParkReport {
	return CarParkReport{
		UpdatedAt: report.UpdatedAt,
		IsStale:   report.IsStale,
		CarParks: mapSlice(report.CarParks, func(carPark carpark.CarPark) CarPark {
			return toCarPark(carPark)
		}),
	}
}

func fromCarParkReport(report CarParkReport) carpark.Report {
	return carpark.Report{
		UpdatedAt: report.UpdatedAt,
		IsStale:   report.IsStale,
		CarParks: mapSlice(report.CarParks, func(carPark CarPark) carpark.CarPark {
			return fromCarPark(carPark)
		}),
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
