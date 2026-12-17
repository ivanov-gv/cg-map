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
	start, end       geo.Position
	lengthMetres     float64
	directionDegrees mo.Option[float64]
}

// vehicleMovementUpdate holds one vehicle's current report, its previous movement and the check window.
type vehicleMovementUpdate struct {
	trackedVehicle TrackedVehicle
	previous       movement.VehicleMovementState
	elapsedSeconds float64
	positionCount  int
	limitMetres    float64
}

// MovementTracker uses IdentityTracker's stable ids and adds second-by-second positions.
type MovementTracker struct {
	network          *routes.Network
	identityTracker  *IdentityTracker
	vehicleMovements map[string]movement.VehicleMovementState
}

// NewMovementTracker returns a movement tracker that continues from state.
func NewMovementTracker(network *routes.Network, state movement.State) *MovementTracker {
	return &MovementTracker{
		network:          network,
		identityTracker:  NewIdentityTracker(state.TrackerState),
		vehicleMovements: maps.Clone(state.VehicleMovements),
	}
}

// State returns the movement tracker state as plain data that survives a JSON round trip.
func (movementTracker *MovementTracker) State() movement.State {
	return movement.State{
		TrackerState:     movementTracker.identityTracker.State(),
		VehicleMovements: maps.Clone(movementTracker.vehicleMovements),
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
	rememberedMovements := make(map[string]movement.VehicleMovementState, len(rememberedVehicleIDs))
	for _, vehicleID := range rememberedVehicleIDs {
		if vehicleMovement, found := movementTracker.vehicleMovements[vehicleID]; found {
			rememberedMovements[vehicleID] = vehicleMovement
		}
	}

	movingVehicles := make([]movement.MovingVehicle, len(trackedVehicles))
	for index, trackedVehicle := range trackedVehicles {
		previousMovement := movementTracker.vehicleMovements[trackedVehicle.ID]
		movingVehicle, movementState := movementTracker.updateMovingVehicle(vehicleMovementUpdate{
			trackedVehicle: trackedVehicle,
			previous:       previousMovement,
			elapsedSeconds: elapsedSeconds,
			positionCount:  positionCount,
			limitMetres:    limitMetres,
		})
		rememberedMovements[trackedVehicle.ID] = movementState
		movingVehicles[index] = movingVehicle
	}
	movementTracker.vehicleMovements = rememberedMovements
	return movement.Movement{
		StartsAt:     checkedAt,
		TrustedUntil: checkedAt.Add(maxStaleAge),
		Vehicles:     movingVehicles,
	}
}

func (movementTracker *MovementTracker) updateMovingVehicle(
	update vehicleMovementUpdate,
) (movement.MovingVehicle, movement.VehicleMovementState) {
	vehicle := update.trackedVehicle.Vehicle
	reported := vehicle.position()
	lastPosition, hasPreviousPositions := lo.Last(update.previous.Positions)
	previousDirection := lastPosition.DirectionDegrees

	var positions []movement.MovingPosition
	if !update.trackedVehicle.WasReportedLastCheck || !hasPreviousPositions {
		direction := previousDirection
		if update.trackedVehicle.Moved {
			direction = vehicle.DirectionDegrees
		}
		placedPosition := movementTracker.placed(vehicle.Route, reported)
		positions = []movement.MovingPosition{{Position: placedPosition, DirectionDegrees: direction}}
	} else {
		drawnPosition, remainingPieces := continueFrom(update.previous.Positions, update.elapsedSeconds)
		pieces := append(remainingPieces, movementTracker.piecesToReport(update)...)
		if len(pieces) == 0 {
			positions = []movement.MovingPosition{{Position: drawnPosition, DirectionDegrees: previousDirection}}
		} else {
			positions = positionsAlong(pieces, update.positionCount)
		}
	}

	movementState := movement.VehicleMovementState{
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

func (movementTracker *MovementTracker) piecesToReport(update vehicleMovementUpdate) []piece {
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
	for _, endpoints := range lo.Window(points, minimumPositionCount) {
		start, _ := lo.First(endpoints)
		end, _ := lo.Last(endpoints)
		lengthMetres := geomath.DistanceMetres(start, end)
		if lengthMetres == 0 {
			continue
		}
		directionDegrees := lastMovingPosition.DirectionDegrees
		if update.trackedVehicle.Moved {
			directionDegrees = mo.Some(roundDirection(geomath.CompassDirection(start, end)))
		}
		pieces = append(pieces, piece{
			start:            start,
			end:              end,
			lengthMetres:     lengthMetres,
			directionDegrees: directionDegrees,
		})
	}
	if isOnRoute {
		pieces = leadBackOntoRouteWithRouteDirection(pieces, lastMovingPosition.Position, routePath)
	}
	return pieces
}

// leadBackOntoRouteWithRouteDirection gives a piece leading from the last drawn position back onto the
// route the direction of the route itself, so rejoining a line does not briefly turn the vehicle sideways.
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
	firstPiece.directionDegrees = routePiece.directionDegrees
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
	for _, stepPair := range lo.Window(unplayedSteps, minimumPositionCount) {
		firstStep, _ := lo.First(stepPair)
		secondStep, _ := lo.Last(stepPair)
		lengthMetres := geomath.DistanceMetres(firstStep.Position, secondStep.Position)
		if lengthMetres > 0 {
			pieces = append(pieces, piece{
				start:            firstStep.Position,
				end:              secondStep.Position,
				lengthMetres:     lengthMetres,
				directionDegrees: firstStep.DirectionDegrees,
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

func positionsAlong(pieces []piece, positionCount int) []movement.MovingPosition {
	totalLengthMetres := 0.0
	for _, currentPiece := range pieces {
		totalLengthMetres += currentPiece.lengthMetres
	}

	positions := make([]movement.MovingPosition, 0, positionCount)
	remainingPieces := pieces
	currentPiece, _ := lo.First(remainingPieces)
	lastPiece, _ := lo.Last(pieces)
	distanceBeforePieceMetres := 0.0
	lastStepIndex := positionCount - 1

	for stepIndex := range positionCount {
		targetDistanceMetres := totalLengthMetres * float64(stepIndex) / float64(lastStepIndex)
		for len(remainingPieces) > 1 && targetDistanceMetres > distanceBeforePieceMetres+currentPiece.lengthMetres {
			distanceBeforePieceMetres += currentPiece.lengthMetres
			remainingPieces = remainingPieces[1:]
			currentPiece, _ = lo.First(remainingPieces)
		}
		pieceFraction := (targetDistanceMetres - distanceBeforePieceMetres) / currentPiece.lengthMetres
		position := currentPiece.start
		if stepIndex == lastStepIndex {
			position = lastPiece.end
		} else if pieceFraction > 0 {
			eastMetres, northMetres := geomath.OffsetMetres(currentPiece.start, currentPiece.end)
			position = geomath.Move(currentPiece.start, eastMetres*pieceFraction, northMetres*pieceFraction)
		}
		positions = append(positions, movement.MovingPosition{Position: position, DirectionDegrees: currentPiece.directionDegrees})
	}
	return positions
}
