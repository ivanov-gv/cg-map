package live

import (
	"cmp"
	"math"
	"slices"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
)

// toMessage maps a trusted live snapshot to its wire JSON message without performing checks.
func toMessage(snapshot modelLive.Snapshot, sentAt time.Time) Message {
	var vehiclesBlock *VehiclesBlock
	if trustedVehicles, hasVehicles := snapshot.Vehicles.Get(); hasVehicles {
		mappedVehicles := toVehiclesBlock(trustedVehicles)
		vehiclesBlock = &mappedVehicles
	}

	var carParksBlock *CarParksBlock
	if trustedCarParks, hasCarParks := snapshot.CarParks.Get(); hasCarParks {
		mappedCarParks := toCarParksBlock(trustedCarParks)
		carParksBlock = &mappedCarParks
	}

	return Message{
		Version:  messageFormatVersion,
		SentAt:   formatMillis(sentAt),
		Vehicles: vehiclesBlock,
		CarParks: carParksBlock,
	}
}

func toVehiclesBlock(trustedMovement movement.Movement) VehiclesBlock {
	items := make([]VehicleItem, len(trustedMovement.Vehicles))
	for vehicleIndex, movingVehicle := range trustedMovement.Vehicles {
		items[vehicleIndex] = toVehicleItem(movingVehicle)
	}
	return VehiclesBlock{
		StartsAt:     formatMillis(trustedMovement.StartsAt),
		TrustedUntil: formatMillis(trustedMovement.TrustedUntil),
		Items:        items,
	}
}

func toVehicleItem(movingVehicle movement.MovingVehicle) VehicleItem {
	positions := make([]VehiclePosition, len(movingVehicle.Positions))
	for positionIndex, movingPosition := range movingVehicle.Positions {
		var direction any
		if directionDegrees, isKnown := movingPosition.DirectionDegrees.Get(); isKnown {
			direction = directionDegrees
		}
		positions[positionIndex] = VehiclePosition{
			roundCoordinate(movingPosition.Position.Longitude),
			roundCoordinate(movingPosition.Position.Latitude),
			direction,
		}
	}
	return VehicleItem{
		ID:        movingVehicle.ID,
		Line:      movingVehicle.Line,
		Positions: positions,
	}
}

func toCarParksBlock(trustedCarParks carpark.TrustedFreeSpots) CarParksBlock {
	freeSpotsList := make([]CarParkFreeSpots, 0, len(trustedCarParks.CarParks))
	for carParkID, trustedCarPark := range trustedCarParks.CarParks {
		freeSpotsList = append(freeSpotsList, toCarParkFreeSpots(carParkID, trustedCarPark))
	}
	slices.SortFunc(freeSpotsList, func(first, second CarParkFreeSpots) int {
		return cmp.Compare(first.ID, second.ID)
	})
	return CarParksBlock{
		TrustedUntil: formatMillis(trustedCarParks.TrustedUntil),
		FreeSpots:    freeSpotsList,
	}
}

func toCarParkFreeSpots(carParkID carpark.ID, trustedCarPark carpark.TrustedCarPark) CarParkFreeSpots {
	var position *CarParkPosition
	if trustedPosition, hasPosition := trustedCarPark.Position.Get(); hasPosition {
		roundedPosition := CarParkPosition{
			roundCoordinate(trustedPosition.Longitude),
			roundCoordinate(trustedPosition.Latitude),
		}
		position = &roundedPosition
	}
	return CarParkFreeSpots{
		ID:        int64(carParkID),
		FreeSpots: trustedCarPark.FreeSpots,
		Name:      trustedCarPark.Name.OrEmpty(),
		Position:  position,
	}
}

func formatMillis(value time.Time) string {
	return value.UTC().Format(timestampLayout)
}

// roundCoordinate rounds a WGS84 coordinate to 6 decimal places.
func roundCoordinate(coordinate float64) float64 {
	return math.Round(coordinate*coordinateScale) / coordinateScale
}
