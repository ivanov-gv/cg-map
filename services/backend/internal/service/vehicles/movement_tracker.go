package vehicles

import (
	"maps"
	"math"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/geomath"
	"github.com/samber/lo"
	"github.com/samber/mo"
)

// minimumPositionCount preserves both endpoints for a nonzero path.
const minimumPositionCount = 2

// piece is one nonzero segment along the movement path.
type piece struct {
	start, end   geo.Position
	lengthMetres float64
	direction    mo.Option[float64]
}

// vehicleMovementUpdate holds one vehicle's current report, its previous movement and the check window.
type vehicleMovementUpdate struct {
	trackedVehicle TrackedVehicle
	previous       movement.BusMovementState
	elapsedSeconds float64
	positionCount  int
	limitMetres    float64
}

type neighbourPair[T any] struct {
	first  T
	second T
}

func neighbourPairs[T any](items []T) []neighbourPair[T] {
	if len(items) < minimumPositionCount {
		return nil
	}
	pairs := make([]neighbourPair[T], 0, len(items)-1)
	previous, _ := lo.First(items)
	for _, current := range items[1:] {
		pairs = append(pairs, neighbourPair[T]{first: previous, second: current})
		previous = current
	}
	return pairs
}

// MovementTracker uses IdentityTracker's stable ids and adds second-by-second positions.
type MovementTracker struct {
	network         *routes.Network
	identityTracker *IdentityTracker
	buses           map[string]movement.BusMovementState
}

// NewMovementTracker returns a movement tracker that continues from state.
func NewMovementTracker(network *routes.Network, state movement.MovementState) *MovementTracker {
	return &MovementTracker{
		network:         network,
		identityTracker: NewIdentityTracker(state.TrackerState),
		buses:           maps.Clone(state.BusMovements),
	}
}

// State returns the movement tracker state as plain data that survives a JSON round trip.
func (movementTracker *MovementTracker) State() movement.MovementState {
	return movement.MovementState{
		TrackerState: movementTracker.identityTracker.State(),
		BusMovements: maps.Clone(movementTracker.buses),
	}
}

// Update returns each vehicle's positions since the previous report and remembers this check.
func (movementTracker *MovementTracker) Update(vehicles []Vehicle, checkedAt time.Time) movement.Movement {
	previousCheckedAt := movementTracker.identityTracker.PreviousCheckedAt()
	trackedVehicles := movementTracker.identityTracker.Update(vehicles, checkedAt)

	elapsedSeconds := 0.0
	if !previousCheckedAt.IsZero() {
		elapsedSeconds = checkedAt.Sub(previousCheckedAt).Seconds()
	}
	positionCount := max(minimumPositionCount, int(math.Ceil(elapsedSeconds))+1)
	limitMetres := maxSpeedMetresPerSecond*elapsedSeconds + matchToleranceMetres

	rememberedVehicleIDs := movementTracker.identityTracker.RememberedVehicleIDs()
	rememberedBuses := make(map[string]movement.BusMovementState, len(rememberedVehicleIDs))
	for _, vehicleID := range rememberedVehicleIDs {
		if busMovement, found := movementTracker.buses[vehicleID]; found {
			rememberedBuses[vehicleID] = busMovement
		}
	}

	movingVehicles := make([]movement.MovingVehicle, len(trackedVehicles))
	for index, trackedVehicle := range trackedVehicles {
		previousBusMovement := movementTracker.buses[trackedVehicle.ID]
		movingVehicle, movementState := movementTracker.updateMovingVehicle(vehicleMovementUpdate{
			trackedVehicle: trackedVehicle,
			previous:       previousBusMovement,
			elapsedSeconds: elapsedSeconds,
			positionCount:  positionCount,
			limitMetres:    limitMetres,
		})
		rememberedBuses[trackedVehicle.ID] = movementState
		movingVehicles[index] = movingVehicle
	}
	movementTracker.buses = rememberedBuses
	return movement.Movement{
		StartsAt:     checkedAt,
		TrustedUntil: checkedAt.Add(maxStaleAge),
		Vehicles:     movingVehicles,
	}
}

func (movementTracker *MovementTracker) updateMovingVehicle(
	update vehicleMovementUpdate,
) (movement.MovingVehicle, movement.BusMovementState) {
	vehicle := update.trackedVehicle.Vehicle
	reported := vehicle.position()
	lastPosition, hasPreviousPositions := lo.Last(update.previous.Positions)
	previousDirection := lastPosition.DirectionDegrees

	var positions []movement.MovingPosition
	if !update.trackedVehicle.WasReportedLastCheck || !hasPreviousPositions {
		placedPosition := movementTracker.placed(vehicle.Route, reported)
		positions = []movement.MovingPosition{{Position: placedPosition, DirectionDegrees: previousDirection}}
	} else {
		drawnPosition, remainingPieces := continueFrom(update.previous.Positions, update.elapsedSeconds)
		pieces := append(remainingPieces, movementTracker.way(update)...)
		if len(pieces) == 0 {
			positions = []movement.MovingPosition{{Position: drawnPosition, DirectionDegrees: previousDirection}}
		} else {
			positions = play(pieces, update.positionCount)
		}
	}

	movementState := movement.BusMovementState{
		LastReportedPosition: reported,
		Positions:            positions,
	}
	movingVehicle := movement.MovingVehicle{
		ID:        update.trackedVehicle.ID,
		Line:      vehicle.Route,
		Positions: positions,
	}
	return movingVehicle, movementState
}

func (movementTracker *MovementTracker) way(update vehicleMovementUpdate) []piece {
	vehicle := update.trackedVehicle.Vehicle
	reported := vehicle.position()
	routePath, isOnRoute := movementTracker.network.Follow(
		vehicle.Route,
		update.previous.LastReportedPosition,
		reported,
		update.limitMetres,
	)
	if !isOnRoute {
		routePath = []geo.Position{movementTracker.placed(vehicle.Route, reported)}
	}
	lastMovingPosition, _ := lo.Last(update.previous.Positions)
	points := append([]geo.Position{lastMovingPosition.Position}, routePath...)
	pieces := make([]piece, 0, len(points)-1)
	for _, pair := range neighbourPairs(points) {
		lengthMetres := geomath.DistanceMetres(pair.first, pair.second)
		if lengthMetres == 0 {
			continue
		}
		direction := lastMovingPosition.DirectionDegrees
		if update.trackedVehicle.Moved {
			direction = mo.Some(roundDirection(geomath.CompassDirection(pair.first, pair.second)))
		}
		pieces = append(pieces, piece{
			start:        pair.first,
			end:          pair.second,
			lengthMetres: lengthMetres,
			direction:    direction,
		})
	}
	if isOnRoute {
		pieces = leadBackOntoRouteWithRouteDirection(pieces, lastMovingPosition.Position, routePath)
	}
	return pieces
}

// leadBackOntoRouteWithRouteDirection gives a piece leading from the last drawn position back onto the
// route the direction of the route itself, so rejoining a line does not briefly turn the bus sideways.
func leadBackOntoRouteWithRouteDirection(
	pieces []piece,
	lastDrawnPosition geo.Position,
	routePath []geo.Position,
) []piece {
	firstPiece, hasFirstPiece := lo.First(pieces)
	if !hasFirstPiece {
		return pieces
	}
	routePiece, hasRoutePiece := lo.First(pieces[1:])
	routeStart, hasRouteStart := lo.First(routePath)
	if !hasRoutePiece || !hasRouteStart {
		return pieces
	}
	if firstPiece.start != lastDrawnPosition || firstPiece.end != routeStart {
		return pieces
	}
	firstPiece.direction = routePiece.direction
	return append([]piece{firstPiece}, pieces[1:]...)
}

func continueFrom(positions []movement.MovingPosition, elapsedSeconds float64) (geo.Position, []piece) {
	if elapsedSeconds < 0 {
		elapsedSeconds = 0
	}
	elapsedWholeSeconds := int(math.Floor(elapsedSeconds))
	if elapsedWholeSeconds+1 >= len(positions) {
		lastPosition, _ := lo.Last(positions)
		return lastPosition.Position, nil
	}

	remainingPositions := positions[elapsedWholeSeconds:]
	currentStep, _ := lo.First(remainingPositions)
	nextStep, _ := lo.First(remainingPositions[1:])
	fraction := elapsedSeconds - float64(elapsedWholeSeconds)
	drawnPosition := currentStep.Position
	if fraction > 0 {
		eastMetres, northMetres := geomath.OffsetMetres(currentStep.Position, nextStep.Position)
		drawnPosition = geomath.Move(drawnPosition, eastMetres*fraction, northMetres*fraction)
	}

	unplayedSteps := append(
		[]movement.MovingPosition{{Position: drawnPosition, DirectionDegrees: currentStep.DirectionDegrees}},
		remainingPositions[1:]...,
	)
	var pieces []piece
	for _, pair := range neighbourPairs(unplayedSteps) {
		lengthMetres := geomath.DistanceMetres(pair.first.Position, pair.second.Position)
		if lengthMetres > 0 {
			pieces = append(pieces, piece{
				start:        pair.first.Position,
				end:          pair.second.Position,
				lengthMetres: lengthMetres,
				direction:    pair.first.DirectionDegrees,
			})
		}
	}
	return drawnPosition, pieces
}

func (movementTracker *MovementTracker) placed(line string, reported geo.Position) geo.Position {
	if position, found := movementTracker.network.Place(line, reported); found {
		return position
	}
	return reported
}

func play(pieces []piece, positionCount int) []movement.MovingPosition {
	totalLengthMetres := 0.0
	for _, currentPiece := range pieces {
		totalLengthMetres += currentPiece.lengthMetres
	}

	positions := make([]movement.MovingPosition, 0, positionCount)
	remainingPieces := pieces
	currentPiece, _ := lo.First(remainingPieces)
	lastPiece, _ := lo.Last(pieces)
	distanceBeforePiece := 0.0
	lastStepIndex := positionCount - 1

	for stepIndex := range positionCount {
		targetDistance := totalLengthMetres * float64(stepIndex) / float64(lastStepIndex)
		for len(remainingPieces) > 1 && targetDistance > distanceBeforePiece+currentPiece.lengthMetres {
			distanceBeforePiece += currentPiece.lengthMetres
			remainingPieces = remainingPieces[1:]
			currentPiece, _ = lo.First(remainingPieces)
		}
		pieceFraction := (targetDistance - distanceBeforePiece) / currentPiece.lengthMetres
		position := currentPiece.start
		if stepIndex == lastStepIndex {
			position = lastPiece.end
		} else if pieceFraction > 0 {
			eastMetres, northMetres := geomath.OffsetMetres(currentPiece.start, currentPiece.end)
			position = geomath.Move(currentPiece.start, eastMetres*pieceFraction, northMetres*pieceFraction)
		}
		positions = append(positions, movement.MovingPosition{Position: position, DirectionDegrees: currentPiece.direction})
	}
	return positions
}
