// Package streetpaths connects route stops along the nearest legal street paths.
package streetpaths

import (
	"math"
	"slices"
	"sort"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/street"
	"github.com/samber/lo"
	"github.com/samber/mo"
)

const (
	candidateRadiusMetres         = 60 // Stops farther from roads use their original position.
	maximumCandidateCount         = 8  // Limit per-stop route alternatives to keep path search bounded.
	stopDistancePenaltyWeight     = 3  // Prefer road distance but penalize projections far from stops.
	maximumStraightDistanceFactor = 3
	maximumDetourMetres           = 2500 // Bound each street search beyond three times the direct distance.
)

type candidate struct {
	segment        mo.Option[int]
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
	if len(stops) == 0 {
		return nil
	}

	layers, stopPoints := service.candidateLayers(stops)
	firstLayer, _ := lo.First(layers)
	states := initialPathStates(firstLayer)
	previousStop, _ := lo.First(stopPoints)
	for stopIndex, targets := range layers {
		if stopIndex == 0 {
			continue
		}
		straightDistanceMetres := distanceMetres(previousStop, stopPoints[stopIndex])
		states = service.nextPathStates(states, targets, straightDistanceMetres)
		previousStop = stopPoints[stopIndex]
	}

	bestPath := bestState(states).path
	simplifiedPath := simplifyPath(bestPath)
	return lo.Map(simplifiedPath, func(position point, _ int) geo.Position {
		return unproject(position)
	})
}

func (service *Service) candidateLayers(stops []geo.Position) ([][]candidate, []point) {
	stopPoints := make([]point, len(stops))
	layers := make([][]candidate, len(stops))
	for index, stop := range stops {
		stopPoints[index] = project(stop)
		layers[index] = service.candidates(stopPoints[index])
		if len(layers[index]) == 0 {
			layers[index] = []candidate{{segment: mo.None[int](), position: stopPoints[index]}}
		}
	}
	return layers, stopPoints
}

func initialPathStates(firstLayer []candidate) []pathState {
	return lo.Map(firstLayer, func(current candidate, _ int) pathState {
		return pathState{
			candidate: current,
			cost:      stopDistancePenaltyWeight * current.distanceMetres,
			path:      []point{current.position},
		}
	})
}

func (service *Service) nextPathStates(previousStates []pathState, targets []candidate, straightDistanceMetres float64) []pathState {
	nextStates := make([]pathState, len(targets))
	for index := range nextStates {
		nextStates[index].cost = math.Inf(1)
	}
	connected := false
	maximumDistanceMetres := straightDistanceMetres*maximumStraightDistanceFactor + maximumDetourMetres
	for _, previous := range previousStates {
		paths := service.pathsFrom(previous.candidate, targets, maximumDistanceMetres)
		for targetIndex := range targets {
			path, found := paths[targetIndex]
			if !found {
				continue
			}
			cost := previous.cost + path.distanceMetres + stopDistancePenaltyWeight*targets[targetIndex].distanceMetres
			if cost >= nextStates[targetIndex].cost {
				continue
			}
			connected = true
			nextStates[targetIndex] = pathState{
				candidate: targets[targetIndex],
				cost:      cost,
				path:      slices.Concat(previous.path, path.path[1:]),
			}
		}
	}
	if connected {
		return nextStates
	}
	return straightPathStates(previousStates, targets, straightDistanceMetres)
}

func straightPathStates(previousStates []pathState, targets []candidate, straightDistanceMetres float64) []pathState {
	bestPrevious := bestState(previousStates)
	return lo.Map(targets, func(target candidate, _ int) pathState {
		return pathState{
			candidate: target,
			cost:      bestPrevious.cost + straightDistanceMetres + stopDistancePenaltyWeight*target.distanceMetres,
			path:      slices.Concat(bestPrevious.path, []point{target.position}),
		}
	})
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
			stopDistanceMetres := distanceMetres(projected, stop)
			if stopDistanceMetres <= candidateRadiusMetres {
				result = append(result, candidate{
					segment:        mo.Some(segmentIndex),
					fraction:       fraction,
					position:       projected,
					distanceMetres: stopDistanceMetres,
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

func bestState(states []pathState) pathState {
	return lo.MinBy(states, func(left, right pathState) bool {
		return left.cost < right.cost
	})
}
