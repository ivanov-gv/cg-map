package live

import (
	"cmp"
	"math"
	"slices"
	"time"

	livev1 "github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// toLiveState maps a trusted snapshot to the generated protocol message.
func toLiveState(snapshot modelLive.Snapshot, sentAt time.Time) *livev1.LiveState {
	state := &livev1.LiveState{SentAt: timestamppb.New(sentAt)}
	if trustedVehicles, hasVehicles := snapshot.Vehicles.Get(); hasVehicles {
		state.Vehicles = toVehicleState(trustedVehicles)
	}
	if trustedCarParks, hasCarParks := snapshot.CarParks.Get(); hasCarParks {
		state.CarParks = toCarParkState(trustedCarParks)
	}
	return state
}

// toVehicleState maps trusted movement timestamps and vehicles to protobuf state.
func toVehicleState(trustedMovement movement.Movement) *livev1.VehicleState {
	vehicles := make([]*livev1.Vehicle, len(trustedMovement.Vehicles))
	for vehicleIndex, movingVehicle := range trustedMovement.Vehicles {
		vehicles[vehicleIndex] = toVehicle(movingVehicle)
	}
	return &livev1.VehicleState{
		StartsAt:     timestamppb.New(trustedMovement.StartsAt),
		TrustedUntil: timestamppb.New(trustedMovement.TrustedUntil),
		Vehicles:     vehicles,
	}
}

// toVehicle maps one vehicle while preserving whether each direction is known.
func toVehicle(movingVehicle movement.MovingVehicle) *livev1.Vehicle {
	positions := make([]*livev1.VehiclePosition, len(movingVehicle.Positions))
	for positionIndex, movingPosition := range movingVehicle.Positions {
		var directionDegrees *float64
		if direction, isKnown := movingPosition.DirectionDegrees.Get(); isKnown {
			directionDegrees = &direction
		}
		positions[positionIndex] = &livev1.VehiclePosition{
			Longitude:        roundCoordinate(movingPosition.Position.Longitude),
			Latitude:         roundCoordinate(movingPosition.Position.Latitude),
			DirectionDegrees: directionDegrees,
		}
	}
	return &livev1.Vehicle{
		Id:        movingVehicle.ID,
		Line:      movingVehicle.Line,
		Positions: positions,
	}
}

// toCarParkState maps trusted free spots in stable ID order.
func toCarParkState(trustedCarParks carpark.TrustedFreeSpots) *livev1.CarParkState {
	carParks := make([]*livev1.CarPark, 0, len(trustedCarParks.CarParks))
	for carParkID, trustedCarPark := range trustedCarParks.CarParks {
		carParks = append(carParks, toCarPark(carParkID, trustedCarPark))
	}
	slices.SortFunc(carParks, func(first, second *livev1.CarPark) int {
		return cmp.Compare(first.Id, second.Id)
	})
	return &livev1.CarParkState{
		TrustedUntil: timestamppb.New(trustedCarParks.TrustedUntil),
		CarParks:     carParks,
	}
}

// toCarPark maps a count and includes optional metadata only when it is present.
func toCarPark(carParkID carpark.ID, trustedCarPark carpark.TrustedCarPark) *livev1.CarPark {
	carPark := &livev1.CarPark{Id: int64(carParkID), FreeSpots: int32(trustedCarPark.FreeSpots)}
	if name, hasName := trustedCarPark.Name.Get(); hasName {
		carPark.Name = &name
	}
	if trustedPosition, hasPosition := trustedCarPark.Position.Get(); hasPosition {
		carPark.Position = &livev1.Position{
			Longitude: roundCoordinate(trustedPosition.Longitude),
			Latitude:  roundCoordinate(trustedPosition.Latitude),
		}
	}
	return carPark
}

// roundCoordinate rounds a WGS84 coordinate to 6 decimal places.
func roundCoordinate(coordinate float64) float64 {
	return math.Round(coordinate*coordinateScale) / coordinateScale
}
