// Package streetpaths connects route stops along the nearest legal street paths.
package streetpaths

import (
	"math"
	"sort"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/street"
	"github.com/samber/lo"
)

const (
	metresPerDegree           = 111320 // The local flat projection uses a stable metres-per-degree scale.
	projectionLatitudeDegrees = 42.44  // The source roads are in this latitude band.
	gridCellMetres            = 100    // Three cells cover the 60 m candidate radius.
	segmentSampleMetres       = 50     // Samples keep long segments indexed across every nearby grid cell.
	candidateRadiusMetres     = 60     // Stops farther from roads use their original position.
	maximumCandidateCount     = 8      // Limit per-stop route alternatives to keep path search bounded.
	straightDistanceWeight    = 3      // Prefer road distance but penalize projections far from stops.
	maximumDetourMetres       = 2500   // Bound each street search beyond three times the direct distance.
	pathSimplificationMetres  = 1      // Keep turns only when they move the line by at least one metre.
	duplicatePositionMetres   = 0.05   // Drop projection duplicates before simplifying the path.
	minimumPathPointCount     = 2      // A route stretch has a start and an end.
	minimumSimplifiablePoints = 3      // Simplification needs two endpoints and an interior point.
	pathEndpointCount         = 2      // Each graph result adds its projected start and end.
	degreesPerHalfCircle      = 180    // Convert the fixed projection latitude to radians.
)

type point struct {
	x float64
	y float64
}

type candidate struct {
	segment        int
	fraction       float64
	position       point
	distanceMetres float64
}

type pathState struct {
	candidate candidate
	cost      float64
	path      []point
}

// Service is an immutable directed graph of street segments.
type Service struct {
	nodes    []graphNode
	segments []segment
	cells    map[gridCell][]int
}

// NewService builds a directed street graph from the supplied street geometries.
func NewService(streets []street.Street) *Service {
	service := &Service{cells: make(map[gridCell][]int)}
	nodeIDs := make(map[geo.Position]int)
	for _, current := range streets {
		var previousPosition geo.Position
		hasPreviousPosition := false
		for _, currentPosition := range current.Path {
			if !hasPreviousPosition {
				previousPosition = currentPosition
				hasPreviousPosition = true
				continue
			}
			if current.IsForward {
				service.addSegment(previousPosition, currentPosition, nodeIDs)
			}
			if current.IsBackward {
				service.addSegment(currentPosition, previousPosition, nodeIDs)
			}
			previousPosition = currentPosition
		}
	}
	return service
}

// Path returns the simplest street path between ordered stops, using straight lines when needed.
func (service *Service) Path(stops []geo.Position) []geo.Position {
	path, _ := service.PathWithStraightStretchCount(stops)
	return path
}

// PathWithStraightStretchCount returns the path and the number of stretches that needed a straight fallback.
func (service *Service) PathWithStraightStretchCount(stops []geo.Position) ([]geo.Position, int) {
	if len(stops) == 0 {
		return nil, 0
	}

	layers, stopPoints := service.candidateLayers(stops)
	firstLayer, _ := lo.First(layers)
	states := initialPathStates(firstLayer)
	previousStop, _ := lo.First(stopPoints)
	straightStretchCount := 0
	for stopIndex, targets := range layers {
		if stopIndex == 0 {
			continue
		}
		straightDistance := distance(previousStop, stopPoints[stopIndex])
		var stayedStraight bool
		states, stayedStraight = service.nextPathStates(states, targets, straightDistance)
		if stayedStraight {
			straightStretchCount++
		}
		previousStop = stopPoints[stopIndex]
	}

	bestPath := bestState(states).path
	simplified := simplifyPath(bestPath)
	result := make([]geo.Position, len(simplified))
	for index, current := range simplified {
		result[index] = unproject(current)
	}
	return result, straightStretchCount
}

func (service *Service) candidateLayers(stops []geo.Position) ([][]candidate, []point) {
	stopPoints := make([]point, len(stops))
	layers := make([][]candidate, len(stops))
	for index, stop := range stops {
		stopPoints[index] = project(stop)
		layers[index] = service.candidates(stopPoints[index])
		if len(layers[index]) == 0 {
			layers[index] = []candidate{{segment: -1, position: stopPoints[index]}}
		}
	}
	return layers, stopPoints
}

func initialPathStates(firstLayer []candidate) []pathState {
	states := make([]pathState, len(firstLayer))
	for index, current := range firstLayer {
		states[index] = pathState{
			candidate: current,
			cost:      straightDistanceWeight * current.distanceMetres,
			path:      []point{current.position},
		}
	}
	return states
}

func (service *Service) nextPathStates(previousStates []pathState, targets []candidate, straightDistance float64) ([]pathState, bool) {
	nextStates := make([]pathState, len(targets))
	for index := range nextStates {
		nextStates[index].cost = math.Inf(1)
	}
	connected := false
	for _, previous := range previousStates {
		if previous.candidate.segment < 0 {
			continue
		}
		paths := service.pathsFrom(previous.candidate, targets, straightDistance*straightDistanceWeight+maximumDetourMetres)
		for targetIndex := range targets {
			path, found := paths[targetIndex]
			if !found {
				continue
			}
			cost := previous.cost + path.distanceMetres + straightDistanceWeight*targets[targetIndex].distanceMetres
			if cost >= nextStates[targetIndex].cost {
				continue
			}
			connected = true
			nextStates[targetIndex] = pathState{
				candidate: targets[targetIndex],
				cost:      cost,
				path:      appendPath(previous.path, path.path[1:]),
			}
		}
	}
	if connected {
		return nextStates, false
	}
	return straightPathStates(previousStates, targets, straightDistance), true
}

func straightPathStates(previousStates []pathState, targets []candidate, straightDistance float64) []pathState {
	bestPrevious := bestState(previousStates)
	nextStates := make([]pathState, len(targets))
	for targetIndex, target := range targets {
		nextStates[targetIndex] = pathState{
			candidate: target,
			cost:      bestPrevious.cost + straightDistance + straightDistanceWeight*target.distanceMetres,
			path:      appendPath(bestPrevious.path, []point{target.position}),
		}
	}
	return nextStates
}

func (service *Service) addSegment(start, end geo.Position, nodeIDs map[geo.Position]int) {
	startPoint := project(start)
	endPoint := project(end)
	length := distance(startPoint, endPoint)
	if length == 0 {
		return
	}
	from := service.node(start, startPoint, nodeIDs)
	to := service.node(end, endPoint, nodeIDs)
	segmentIndex := len(service.segments)
	service.segments = append(service.segments, segment{from: from, to: to, length: length})
	service.nodes[from].edges = append(service.nodes[from].edges, edge{to: to, length: length})
	service.indexSegment(segmentIndex)
}

func (service *Service) node(position geo.Position, projected point, nodeIDs map[geo.Position]int) int {
	if nodeID, found := nodeIDs[position]; found {
		return nodeID
	}
	nodeID := len(service.nodes)
	nodeIDs[position] = nodeID
	service.nodes = append(service.nodes, graphNode{position: projected})
	return nodeID
}

func (service *Service) indexSegment(segmentIndex int) {
	current := service.segments[segmentIndex]
	start := service.nodes[current.from].position
	end := service.nodes[current.to].position
	sampleCount := int(math.Ceil(current.length / segmentSampleMetres))
	seenCells := make(map[gridCell]struct{})
	for sampleIndex := range sampleCount + 1 {
		fraction := float64(sampleIndex) / float64(sampleCount)
		position := point{
			x: start.x + (end.x-start.x)*fraction,
			y: start.y + (end.y-start.y)*fraction,
		}
		cell := cellFor(position)
		if _, found := seenCells[cell]; found {
			continue
		}
		seenCells[cell] = struct{}{}
		service.cells[cell] = append(service.cells[cell], segmentIndex)
	}
}

func (service *Service) candidates(stop point) []candidate {
	centerCell := cellFor(stop)
	seenSegments := make(map[int]struct{})
	var result []candidate
	for _, cell := range neighboringCells(centerCell) {
		for _, segmentIndex := range service.cells[cell] {
			if _, found := seenSegments[segmentIndex]; found {
				continue
			}
			seenSegments[segmentIndex] = struct{}{}
			current := service.segments[segmentIndex]
			start := service.nodes[current.from].position
			end := service.nodes[current.to].position
			projected, fraction := projectSegment(start, end, stop)
			distanceMetres := distance(projected, stop)
			if distanceMetres <= candidateRadiusMetres {
				result = append(result, candidate{
					segment:        segmentIndex,
					fraction:       fraction,
					position:       projected,
					distanceMetres: distanceMetres,
				})
			}
		}
	}
	sort.SliceStable(result, func(left, right int) bool {
		return result[left].distanceMetres < result[right].distanceMetres
	})
	if len(result) > maximumCandidateCount {
		result = result[:maximumCandidateCount]
	}
	return result
}

func projectSegment(start, end, position point) (point, float64) {
	east := end.x - start.x
	north := end.y - start.y
	lengthSquared := east*east + north*north
	fraction := 0.0
	if lengthSquared > 0 {
		fraction = math.Max(0, math.Min(1, ((position.x-start.x)*east+(position.y-start.y)*north)/lengthSquared))
	}
	return point{x: start.x + east*fraction, y: start.y + north*fraction}, fraction
}

func bestState(states []pathState) pathState {
	best, _ := lo.First(states)
	for _, current := range states {
		if current.cost < best.cost {
			best = current
		}
	}
	return best
}

func appendPath(path []point, next []point) []point {
	result := make([]point, len(path), len(path)+len(next))
	copy(result, path)
	return append(result, next...)
}

func project(position geo.Position) point {
	longitudeScale := metresPerDegree * math.Cos(projectionLatitudeDegrees*math.Pi/degreesPerHalfCircle)
	return point{x: position.Longitude * longitudeScale, y: position.Latitude * metresPerDegree}
}

func unproject(position point) geo.Position {
	longitudeScale := metresPerDegree * math.Cos(projectionLatitudeDegrees*math.Pi/degreesPerHalfCircle)
	return geo.Position{Longitude: position.x / longitudeScale, Latitude: position.y / metresPerDegree}
}

func distance(start, end point) float64 {
	return math.Hypot(end.x-start.x, end.y-start.y)
}

func cellFor(position point) gridCell {
	return gridCell{x: int(math.Floor(position.x / gridCellMetres)), y: int(math.Floor(position.y / gridCellMetres))}
}

func simplifyPath(path []point) []point {
	if len(path) < minimumPathPointCount {
		return path
	}
	unique := make([]point, 0, len(path))
	for _, current := range path {
		lastPosition, hasLastPosition := lo.Last(unique)
		if !hasLastPosition || distance(lastPosition, current) > duplicatePositionMetres {
			unique = append(unique, current)
		}
	}
	if len(unique) < minimumSimplifiablePoints {
		return unique
	}

	firstIndex := 0
	lastIndex := len(unique) - 1
	keepIndexes := map[int]struct{}{firstIndex: {}, lastIndex: {}}
	sections := []pathSection{{start: firstIndex, end: lastIndex}}
	for len(sections) > 0 {
		current, _ := lo.Last(sections)
		sections = sections[:len(sections)-1]
		farthestIndex := -1
		farthestDistance := 0.0
		for index, position := range unique {
			if index <= current.start || index >= current.end {
				continue
			}
			deviation := distanceFromSegment(position, unique[current.start], unique[current.end])
			if deviation > farthestDistance {
				farthestDistance = deviation
				farthestIndex = index
			}
		}
		if farthestDistance > pathSimplificationMetres {
			keepIndexes[farthestIndex] = struct{}{}
			sections = append(sections,
				pathSection{start: current.start, end: farthestIndex},
				pathSection{start: farthestIndex, end: current.end},
			)
		}
	}

	result := make([]point, 0, len(unique))
	for index, current := range unique {
		if _, found := keepIndexes[index]; found {
			result = append(result, current)
		}
	}
	return result
}

func neighboringCells(center gridCell) [9]gridCell {
	return [9]gridCell{
		{x: center.x - 1, y: center.y - 1},
		{x: center.x - 1, y: center.y},
		{x: center.x - 1, y: center.y + 1},
		{x: center.x, y: center.y - 1},
		center,
		{x: center.x, y: center.y + 1},
		{x: center.x + 1, y: center.y - 1},
		{x: center.x + 1, y: center.y},
		{x: center.x + 1, y: center.y + 1},
	}
}

func distanceFromSegment(position, start, end point) float64 {
	projected, _ := projectSegment(start, end, position)
	return distance(position, projected)
}

type pathSection struct {
	start int
	end   int
}
