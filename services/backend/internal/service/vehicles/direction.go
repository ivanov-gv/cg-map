package vehicles

import (
	"math"
	"sort"
	"strconv"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/geomath"
	"github.com/samber/mo"
)

// Direction tracking constants, identical to apps/web/src/transport/vehicle-direction.js.
const (
	// minMovementMetres is how far a vehicle must move before its direction changes; smaller moves may be GPS noise.
	minMovementMetres = 20.0
	// maxSpeedMetresPerSecond limits how far one vehicle can plausibly travel between checks.
	maxSpeedMetresPerSecond = 30.0
	// matchToleranceMetres is added to the distance a vehicle can plausibly travel between checks.
	matchToleranceMetres = 50.0
	// maxTrackingGap is the longest pause between checks that still allows matching vehicles.
	maxTrackingGap = 60 * time.Second

	degreesPerCircle = 360
	// publishedStepsPerDegree rounds published directions to one decimal place.
	publishedStepsPerDegree = 10
)

// TrackedVehicle is a vehicle with a stable id and, when known, a direction.
// Moved is true when the vehicle moved at least minMovementMetres from its anchor.
type TrackedVehicle struct {
	ID      string
	Vehicle Vehicle
	Moved   bool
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

// TrackerState is the saved tracker state. Its zero value is a fresh start.
type TrackerState struct {
	PreviousVehicles  []TrackedVehicleState `json:"previousVehicles"`
	PreviousCheckedAt time.Time             `json:"previousCheckedAt"`
	NextID            int                   `json:"nextId"`
}

// Tracker matches vehicles between feed checks and keeps a stable id for each one.
// It is not safe for concurrent use; the feed calls it from its single in-flight refresh.
type Tracker struct {
	state TrackerState
}

// NewTracker returns a tracker that continues from state.
func NewTracker(state TrackerState) *Tracker {
	state.PreviousVehicles = append([]TrackedVehicleState(nil), state.PreviousVehicles...)
	return &Tracker{state: state}
}

// State returns the tracker state as plain data that survives a JSON round trip.
func (tracker *Tracker) State() TrackerState {
	state := tracker.state
	state.PreviousVehicles = append([]TrackedVehicleState(nil), tracker.state.PreviousVehicles...)
	return state
}

// Update returns vehicles with stable ids and DirectionDegrees set for vehicles whose movement is known, and
// remembers this check.
func (tracker *Tracker) Update(vehicles []Vehicle, checkedAt time.Time) []TrackedVehicle {
	elapsed := checkedAt.Sub(tracker.state.PreviousCheckedAt)
	// after a pause, positions are too far apart in time to match reliably
	if tracker.state.PreviousCheckedAt.IsZero() || elapsed < 0 || elapsed > maxTrackingGap {
		tracker.state.PreviousVehicles = nil
	} else {
		tracker.retainRecentVehicles(checkedAt)
	}
	matches := tracker.matchToPreviousVehicles(vehicles, checkedAt)

	trackedVehicles := make([]TrackedVehicle, len(vehicles))
	nextVehicles := make([]TrackedVehicleState, 0, len(vehicles)+len(tracker.state.PreviousVehicles))
	matchedPrevious := make(map[int]bool, len(matches))
	for _, match := range matches {
		matchedPrevious[match.previousIndex] = true
	}
	for vehicleIndex, vehicle := range vehicles {
		position := vehicle.position()
		// a vehicle without a match is new: it starts here with an unknown direction and a new id
		trackedState := TrackedVehicleState{Route: vehicle.Route, MovementAnchor: position}
		moved := false
		match, isMatched := matches[vehicleIndex]
		if isMatched {
			previousVehicle := tracker.state.PreviousVehicles[match.previousIndex]
			trackedState = movedTo(previousVehicle, position, match.separationMetres)
			moved = match.separationMetres >= minMovementMetres
		} else {
			trackedState.ID = tracker.nextVehicleID()
		}
		trackedState.LastSeenAt = checkedAt
		nextVehicles = append(nextVehicles, trackedState)
		trackedVehicles[vehicleIndex] = TrackedVehicle{ID: trackedState.ID, Vehicle: vehicle, Moved: moved}
		direction, isKnown := trackedState.Direction.Get()
		if !isKnown {
			continue
		}

		// publish one decimal place; a direction that rounds up to 360.0 wraps to 0.0
		roundedDirection := roundDirection(direction)
		trackedVehicles[vehicleIndex].Vehicle.DirectionDegrees = mo.Some(roundedDirection)
	}

	for previousIndex, previousVehicle := range tracker.state.PreviousVehicles {
		if matchedPrevious[previousIndex] {
			continue
		}
		nextVehicles = append(nextVehicles, previousVehicle)
	}
	tracker.state.PreviousVehicles = nextVehicles
	tracker.state.PreviousCheckedAt = checkedAt
	return trackedVehicles
}

func (tracker *Tracker) retainRecentVehicles(checkedAt time.Time) {
	rememberedVehicles := make([]TrackedVehicleState, 0, len(tracker.state.PreviousVehicles))
	for _, previousVehicle := range tracker.state.PreviousVehicles {
		timeSinceLastSeen := checkedAt.Sub(previousVehicle.LastSeenAt)
		if timeSinceLastSeen < 0 || timeSinceLastSeen > maxTrackingGap {
			continue
		}
		rememberedVehicles = append(rememberedVehicles, previousVehicle)
	}
	tracker.state.PreviousVehicles = rememberedVehicles
}

func roundDirection(direction float64) float64 {
	return math.Mod(math.Round(direction*publishedStepsPerDegree)/publishedStepsPerDegree, degreesPerCircle)
}

func (tracker *Tracker) nextVehicleID() string {
	tracker.state.NextID++
	return strconv.Itoa(tracker.state.NextID)
}

// vehicleMatch links a vehicle in the current check to a vehicle from the previous check.
type vehicleMatch struct {
	vehicleIndex, previousIndex int
	separationMetres            float64 // from the previous vehicle's movement anchor to the current vehicle's position
	wasReportedLastCheck        bool
}

// matchToPreviousVehicles returns each current vehicle's nearest plausible remembered vehicle on its route.
// The upstream has no vehicle IDs, and each side can be used at most once.
func (tracker *Tracker) matchToPreviousVehicles(vehicles []Vehicle, checkedAt time.Time) map[int]vehicleMatch {
	// collect every plausible pair
	var candidates []vehicleMatch
	for vehicleIndex, vehicle := range vehicles {
		for previousIndex, previousVehicle := range tracker.state.PreviousVehicles {
			if previousVehicle.Route != vehicle.Route {
				continue
			}
			timeSinceLastSeen := checkedAt.Sub(previousVehicle.LastSeenAt)
			maxDistanceMetres := maxSpeedMetresPerSecond*timeSinceLastSeen.Seconds() + matchToleranceMetres
			separationMetres := geomath.DistanceMetres(previousVehicle.MovementAnchor, vehicle.position())
			if separationMetres <= maxDistanceMetres {
				candidates = append(candidates, vehicleMatch{
					vehicleIndex: vehicleIndex, previousIndex: previousIndex, separationMetres: separationMetres,
					wasReportedLastCheck: previousVehicle.LastSeenAt.Equal(tracker.state.PreviousCheckedAt),
				})
			}
		}
	}

	// Match the last report first; stable order keeps equal distances deterministic.
	sort.SliceStable(candidates, func(left, right int) bool {
		if candidates[left].wasReportedLastCheck != candidates[right].wasReportedLastCheck {
			return candidates[left].wasReportedLastCheck
		}
		return candidates[left].separationMetres < candidates[right].separationMetres
	})

	// accept each pair whose current and previous vehicles are both still free
	matches := make(map[int]vehicleMatch, len(candidates))
	usedPrevious := make(map[int]bool, len(candidates))
	for _, candidate := range candidates {
		_, isVehicleMatched := matches[candidate.vehicleIndex]
		if isVehicleMatched || usedPrevious[candidate.previousIndex] {
			continue
		}
		matches[candidate.vehicleIndex] = candidate
		usedPrevious[candidate.previousIndex] = true
	}
	return matches
}

// movedTo returns the vehicle's state after movement from its anchor is confirmed. A vehicle that barely
// moved keeps its anchor and its last direction.
func movedTo(tracked TrackedVehicleState, position geo.Position, separationMetres float64) TrackedVehicleState {
	if separationMetres < minMovementMetres {
		return tracked
	}
	direction := geomath.CompassDirection(tracked.MovementAnchor, position)
	return TrackedVehicleState{ID: tracked.ID, Route: tracked.Route, MovementAnchor: position, Direction: mo.Some(direction)}
}
