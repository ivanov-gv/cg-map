package vehicles

import (
	"math"
	"slices"
	"sort"
	"strconv"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/geomath"
	"github.com/samber/lo"
	"github.com/samber/mo"
)

// Identity and direction tracking constants, identical to apps/web/src/transport/vehicle-direction.js.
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
// WasReportedLastCheck is true when the vehicle matched one present in the immediately preceding check.
type TrackedVehicle struct {
	ID                   string
	Vehicle              Vehicle
	Moved                bool
	WasReportedLastCheck bool
}

// IdentityTracker matches vehicles between feed checks and keeps a stable id and direction for each one.
// It is not safe for concurrent use; the feed calls it from its single in-flight refresh.
type IdentityTracker struct {
	state movement.TrackerState
}

// NewIdentityTracker returns an identity tracker that continues from state.
func NewIdentityTracker(state movement.TrackerState) *IdentityTracker {
	state.PreviousVehicles = slices.Clone(state.PreviousVehicles)
	return &IdentityTracker{state: state}
}

// State returns the identity tracker state as plain data that survives a JSON round trip.
func (identityTracker *IdentityTracker) State() movement.TrackerState {
	state := identityTracker.state
	state.PreviousVehicles = slices.Clone(identityTracker.state.PreviousVehicles)
	return state
}

// PreviousCheckedAt returns the time of the last processed check, or the zero time before the first check.
func (identityTracker *IdentityTracker) PreviousCheckedAt() time.Time {
	return identityTracker.state.PreviousCheckedAt
}

// RememberedVehicleIDs returns the ids of vehicles seen recently enough to match future checks.
func (identityTracker *IdentityTracker) RememberedVehicleIDs() []string {
	return lo.Map(identityTracker.state.PreviousVehicles, func(vehicle movement.TrackedVehicleState, _ int) string {
		return vehicle.ID
	})
}

// Update returns vehicles with stable ids and DirectionDegrees set for vehicles whose movement is known, and
// remembers this check.
func (identityTracker *IdentityTracker) Update(vehicles []Vehicle, checkedAt time.Time) []TrackedVehicle {
	elapsed := checkedAt.Sub(identityTracker.state.PreviousCheckedAt)
	// after a pause, positions are too far apart in time to match reliably
	if identityTracker.state.PreviousCheckedAt.IsZero() || elapsed < 0 || elapsed > maxTrackingGap {
		identityTracker.state.PreviousVehicles = nil
	} else {
		identityTracker.retainRecentVehicles(checkedAt)
	}
	matches := identityTracker.matchToPreviousVehicles(vehicles, checkedAt)

	trackedVehicles := make([]TrackedVehicle, len(vehicles))
	var nextVehicles []movement.TrackedVehicleState
	if capacity := len(vehicles) + len(identityTracker.state.PreviousVehicles); capacity > 0 {
		nextVehicles = make([]movement.TrackedVehicleState, 0, capacity)
	}
	matchedPrevious := make(map[int]bool, len(matches))
	for _, match := range matches {
		matchedPrevious[match.previousIndex] = true
	}
	for vehicleIndex, vehicle := range vehicles {
		match, isMatched := matches[vehicleIndex]
		trackedVehicle, trackedState := identityTracker.trackVehicle(vehicle, match, isMatched, checkedAt)
		nextVehicles = append(nextVehicles, trackedState)
		trackedVehicles[vehicleIndex] = trackedVehicle
	}

	for previousIndex, previousVehicle := range identityTracker.state.PreviousVehicles {
		if matchedPrevious[previousIndex] {
			continue
		}
		nextVehicles = append(nextVehicles, previousVehicle)
	}
	identityTracker.state.PreviousVehicles = nextVehicles
	identityTracker.state.PreviousCheckedAt = checkedAt
	return trackedVehicles
}

func (identityTracker *IdentityTracker) trackVehicle(
	vehicle Vehicle,
	match vehicleMatch,
	isMatched bool,
	checkedAt time.Time,
) (TrackedVehicle, movement.TrackedVehicleState) {
	position := vehicle.position()
	// a vehicle without a match is new: it starts here with an unknown direction and a new id
	trackedState := movement.TrackedVehicleState{Route: vehicle.Route, MovementAnchor: position}
	moved := false
	wasReportedLastCheck := false
	if isMatched {
		previousVehicle := identityTracker.state.PreviousVehicles[match.previousIndex]
		trackedState = movedTo(previousVehicle, position, match.separationMetres)
		moved = match.separationMetres >= minMovementMetres
		wasReportedLastCheck = match.wasReportedLastCheck
	} else {
		trackedState.ID = identityTracker.nextVehicleID()
	}
	trackedState.LastSeenAt = checkedAt

	publishedVehicle := vehicle
	if direction, isKnown := trackedState.Direction.Get(); isKnown {
		// publish one decimal place; a direction that rounds up to 360.0 wraps to 0.0
		publishedVehicle.DirectionDegrees = mo.Some(roundDirection(direction))
	}
	trackedVehicle := TrackedVehicle{
		ID:                   trackedState.ID,
		Vehicle:              publishedVehicle,
		Moved:                moved,
		WasReportedLastCheck: wasReportedLastCheck,
	}
	return trackedVehicle, trackedState
}

func (identityTracker *IdentityTracker) retainRecentVehicles(checkedAt time.Time) {
	rememberedVehicles := make([]movement.TrackedVehicleState, 0, len(identityTracker.state.PreviousVehicles))
	for _, previousVehicle := range identityTracker.state.PreviousVehicles {
		timeSinceLastSeen := checkedAt.Sub(previousVehicle.LastSeenAt)
		if timeSinceLastSeen < 0 || timeSinceLastSeen > maxTrackingGap {
			continue
		}
		rememberedVehicles = append(rememberedVehicles, previousVehicle)
	}
	identityTracker.state.PreviousVehicles = rememberedVehicles
}

func roundDirection(direction float64) float64 {
	return math.Mod(math.Round(direction*publishedStepsPerDegree)/publishedStepsPerDegree, degreesPerCircle)
}

func (identityTracker *IdentityTracker) nextVehicleID() string {
	identityTracker.state.NextID++
	return strconv.Itoa(identityTracker.state.NextID)
}

// vehicleMatch links a vehicle in the current check to a vehicle from the previous check.
type vehicleMatch struct {
	vehicleIndex, previousIndex int
	separationMetres            float64 // from the previous vehicle's movement anchor to the current vehicle's position
	wasReportedLastCheck        bool
}

// matchToPreviousVehicles returns each current vehicle's nearest plausible remembered vehicle on its route.
// The upstream has no vehicle IDs, and each side can be used at most once.
func (identityTracker *IdentityTracker) matchToPreviousVehicles(vehicles []Vehicle, checkedAt time.Time) map[int]vehicleMatch {
	// collect every plausible pair
	var candidates []vehicleMatch
	for vehicleIndex, vehicle := range vehicles {
		for previousIndex, previousVehicle := range identityTracker.state.PreviousVehicles {
			if previousVehicle.Route != vehicle.Route {
				continue
			}
			timeSinceLastSeen := checkedAt.Sub(previousVehicle.LastSeenAt)
			maxDistanceMetres := maxSpeedMetresPerSecond*timeSinceLastSeen.Seconds() + matchToleranceMetres
			separationMetres := geomath.DistanceMetres(previousVehicle.MovementAnchor, vehicle.position())
			if separationMetres <= maxDistanceMetres {
				candidates = append(candidates, vehicleMatch{
					vehicleIndex:         vehicleIndex,
					previousIndex:        previousIndex,
					separationMetres:     separationMetres,
					wasReportedLastCheck: previousVehicle.LastSeenAt.Equal(identityTracker.state.PreviousCheckedAt),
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
func movedTo(tracked movement.TrackedVehicleState, position geo.Position, separationMetres float64) movement.TrackedVehicleState {
	if separationMetres < minMovementMetres {
		return tracked
	}
	direction := geomath.CompassDirection(tracked.MovementAnchor, position)
	return movement.TrackedVehicleState{
		ID:             tracked.ID,
		Route:          tracked.Route,
		MovementAnchor: position,
		Direction:      mo.Some(direction),
	}
}
