package vehicles

import (
	"maps"
	"math"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/geomath"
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

// MovementState is the saved movement tracker state. Its zero value is a fresh start.
// It contains the TrackerState plus per-bus movement history for position interpolation.
type MovementState struct {
	TrackerState TrackerState                `json:"trackerState"`
	BusMovements map[string]BusMovementState `json:"busMovements"`
}

// BusMovementState holds the movement history for a single bus.
type BusMovementState struct {
	LastReportedPosition geo.Position     `json:"lastReportedPosition"`
	Positions            []MovingPosition `json:"positions"`
}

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

// MovementTracker uses Tracker's stable ids and adds second-by-second positions.
type MovementTracker struct {
	network *routes.Network
	tracker *Tracker
	buses   map[string]BusMovementState
}

// NewMovementTracker returns a movement tracker that continues from state.
func NewMovementTracker(network *routes.Network, state MovementState) *MovementTracker {
	return &MovementTracker{network: network, tracker: NewTracker(state.TrackerState), buses: maps.Clone(state.BusMovements)}
}

// State returns the movement tracker state as plain data that survives a JSON round trip.
func (tracker *MovementTracker) State() MovementState {
	return MovementState{TrackerState: tracker.tracker.State(), BusMovements: maps.Clone(tracker.buses)}
}

// Update returns each vehicle's positions since the previous report and remembers this check.
func (tracker *MovementTracker) Update(vehicles []Vehicle, checkedAt time.Time) Movement {
	previousCheckedAt := tracker.tracker.state.PreviousCheckedAt
	previouslyReported := make(map[string]bool, len(tracker.tracker.state.PreviousVehicles))
	for _, previousVehicle := range tracker.tracker.state.PreviousVehicles {
		previouslyReported[previousVehicle.ID] = previousVehicle.LastSeenAt.Equal(previousCheckedAt)
	}

	trackedVehicles := tracker.tracker.Update(vehicles, checkedAt)
	elapsedSeconds := 0.0
	if !previousCheckedAt.IsZero() {
		elapsedSeconds = checkedAt.Sub(previousCheckedAt).Seconds()
	}
	count := max(minimumPositionCount, int(math.Ceil(elapsedSeconds))+1)
	limitMetres := maxSpeedMetresPerSecond*elapsedSeconds + matchToleranceMetres
	rememberedBuses := make(map[string]BusMovementState, len(tracker.tracker.state.PreviousVehicles))
	for _, rememberedVehicle := range tracker.tracker.state.PreviousVehicles {
		if movement, found := tracker.buses[rememberedVehicle.ID]; found {
			rememberedBuses[rememberedVehicle.ID] = movement
		}
	}
	movingVehicles := make([]MovingVehicle, len(trackedVehicles))
	for index, trackedVehicle := range trackedVehicles {
		previous, hasMovementState := tracker.buses[trackedVehicle.ID]
		wasReportedLastCheck := previouslyReported[trackedVehicle.ID] && hasMovementState
		movingVehicle, movementState := tracker.updateMovingVehicle(trackedVehicle, previous, wasReportedLastCheck, elapsedSeconds, count, limitMetres)
		rememberedBuses[trackedVehicle.ID] = movementState
		movingVehicles[index] = movingVehicle
	}
	tracker.buses = rememberedBuses
	return Movement{StartsAt: checkedAt, TrustedUntil: checkedAt.Add(maxStaleAge), Vehicles: movingVehicles}
}

func (tracker *MovementTracker) updateMovingVehicle(trackedVehicle TrackedVehicle, previous BusMovementState, wasReportedLastCheck bool, elapsedSeconds float64, count int, limitMetres float64) (MovingVehicle, BusMovementState) {
	vehicle := trackedVehicle.Vehicle
	reported := vehicle.position()
	var positions []MovingPosition
	previousDirection := mo.None[float64]()
	if len(previous.Positions) > 0 {
		previousDirection = previous.Positions[len(previous.Positions)-1].DirectionDegrees
	}
	if !wasReportedLastCheck || len(previous.Positions) == 0 {
		position := tracker.placed(vehicle.Route, reported)
		positions = []MovingPosition{{Position: position, DirectionDegrees: previousDirection}}
	} else {
		drawnPosition, remainingPieces := continueFrom(previous.Positions, elapsedSeconds)
		pieces := append(remainingPieces, tracker.way(vehicle.Route, previous, reported, limitMetres, trackedVehicle.Moved, previousDirection)...)
		if len(pieces) == 0 {
			positions = []MovingPosition{{Position: drawnPosition, DirectionDegrees: previousDirection}}
		} else {
			positions = play(pieces, count)
		}
	}

	movementState := BusMovementState{
		LastReportedPosition: reported,
		Positions:            positions,
	}
	movingVehicle := MovingVehicle{ID: trackedVehicle.ID, Line: vehicle.Route, Positions: positions}
	return movingVehicle, movementState
}

func (tracker *MovementTracker) way(line string, previous BusMovementState, reported geo.Position, limitMetres float64, moved bool, lastDirection mo.Option[float64]) []piece {
	path, found := tracker.network.Follow(line, previous.LastReportedPosition, reported, limitMetres)
	if !found {
		path = []geo.Position{tracker.placed(line, reported)}
	}
	lastPosition := previous.Positions[len(previous.Positions)-1].Position
	points := append([]geo.Position{lastPosition}, path...)
	pieces := make([]piece, 0, len(points)-1)
	for index := 1; index < len(points); index++ {
		start, end := points[index-1], points[index]
		lengthMetres := geomath.DistanceMetres(start, end)
		if lengthMetres == 0 {
			continue
		}
		direction := lastDirection
		if moved {
			direction = mo.Some(roundDirection(geomath.CompassDirection(start, end)))
		}
		pieces = append(pieces, piece{start: start, end: end, lengthMetres: lengthMetres, direction: direction})
	}
	if found && len(pieces) > 1 && pieces[0].start == lastPosition && pieces[0].end == path[0] {
		pieces[0].direction = pieces[1].direction
	}
	return pieces
}

func continueFrom(positions []MovingPosition, elapsedSeconds float64) (geo.Position, []piece) {
	lastPositionIndex := len(positions) - 1
	if elapsedSeconds < 0 {
		elapsedSeconds = 0
	}
	positionIndex := int(math.Floor(elapsedSeconds))
	if positionIndex >= lastPositionIndex {
		return positions[lastPositionIndex].Position, nil
	}
	fraction := elapsedSeconds - float64(positionIndex)
	drawnPosition := positions[positionIndex].Position
	if fraction > 0 {
		east, north := geomath.OffsetMetres(positions[positionIndex].Position, positions[positionIndex+1].Position)
		drawnPosition = geomath.Move(drawnPosition, east*fraction, north*fraction)
	}

	var pieces []piece
	start := drawnPosition
	direction := positions[positionIndex].DirectionDegrees
	for index := positionIndex + 1; index <= lastPositionIndex; index++ {
		end := positions[index].Position
		lengthMetres := geomath.DistanceMetres(start, end)
		if lengthMetres > 0 {
			pieces = append(pieces, piece{start: start, end: end, lengthMetres: lengthMetres, direction: direction})
		}
		start = end
		direction = positions[index].DirectionDegrees
	}
	return drawnPosition, pieces
}

func (tracker *MovementTracker) placed(line string, reported geo.Position) geo.Position {
	if position, found := tracker.network.Place(line, reported); found {
		return position
	}
	return reported
}

func play(pieces []piece, count int) []MovingPosition {
	totalLengthMetres := 0.0
	for _, currentPiece := range pieces {
		totalLengthMetres += currentPiece.lengthMetres
	}
	positions := make([]MovingPosition, count)
	pieceIndex, distanceBeforePiece := 0, 0.0
	for positionIndex := range positions {
		targetDistance := totalLengthMetres * float64(positionIndex) / float64(count-1)
		for pieceIndex < len(pieces)-1 && targetDistance > distanceBeforePiece+pieces[pieceIndex].lengthMetres {
			distanceBeforePiece += pieces[pieceIndex].lengthMetres
			pieceIndex++
		}
		currentPiece := pieces[pieceIndex]
		pieceFraction := (targetDistance - distanceBeforePiece) / currentPiece.lengthMetres
		position := currentPiece.start
		if positionIndex == len(positions)-1 {
			position = pieces[len(pieces)-1].end
		} else if pieceFraction > 0 {
			east, north := geomath.OffsetMetres(currentPiece.start, currentPiece.end)
			position = geomath.Move(currentPiece.start, east*pieceFraction, north*pieceFraction)
		}
		positions[positionIndex] = MovingPosition{Position: position, DirectionDegrees: currentPiece.direction}
	}
	return positions
}
