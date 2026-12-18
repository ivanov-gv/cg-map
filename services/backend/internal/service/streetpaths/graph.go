package streetpaths

import (
	"container/heap"
	"slices"
)

const pathEndpointCount = 2 // Each graph result adds its projected start and end.

type graphNode struct {
	position point
	edges    []edge
}

type segment struct {
	from         int
	to           int
	lengthMetres float64
}

type edge struct {
	to           int
	lengthMetres float64
}

type pathResult struct {
	distanceMetres float64
	path           []point
}

func (service *Service) pathsFrom(source candidate, targets []candidate, maximumDistanceMetres float64) map[int]pathResult {
	results := make(map[int]pathResult)
	sourceSegmentIndex, hasSourceSegment := source.segment.Get()
	if !hasSourceSegment {
		return results
	}
	sourceSegment := service.segments[sourceSegmentIndex]
	results = service.directPaths(sourceSegmentIndex, source, sourceSegment, targets)
	targetNodes := service.targetStartNodes(targets)
	if len(targetNodes) == 0 {
		return results
	}

	startNode := sourceSegment.to
	startingDistanceMetres := (1 - source.fraction) * sourceSegment.lengthMetres
	distancesMetres, previousNodes := service.shortestDistances(startNode, startingDistanceMetres, targetNodes, maximumDistanceMetres)

	for targetIndex, target := range targets {
		path, found := service.pathToTarget(source, target, startNode, distancesMetres, previousNodes, maximumDistanceMetres)
		if !found {
			continue
		}
		if _, directPathFound := results[targetIndex]; directPathFound {
			continue
		}
		results[targetIndex] = path
	}
	return results
}

func (service *Service) directPaths(sourceSegmentIndex int, source candidate, sourceSegment segment, targets []candidate) map[int]pathResult {
	results := make(map[int]pathResult)
	for targetIndex, target := range targets {
		targetSegmentIndex, hasTargetSegment := target.segment.Get()
		if !hasTargetSegment || sourceSegmentIndex != targetSegmentIndex || target.fraction < source.fraction {
			continue
		}
		distanceMetres := (target.fraction - source.fraction) * sourceSegment.lengthMetres
		results[targetIndex] = pathResult{
			distanceMetres: distanceMetres,
			path:           []point{source.position, target.position},
		}
	}
	return results
}

func (service *Service) targetStartNodes(targets []candidate) map[int]struct{} {
	result := make(map[int]struct{})
	for _, target := range targets {
		segmentIndex, hasSegment := target.segment.Get()
		if hasSegment {
			result[service.segments[segmentIndex].from] = struct{}{}
		}
	}
	return result
}

func (service *Service) shortestDistances(startNode int, startingDistanceMetres float64, targetNodes map[int]struct{}, maximumDistanceMetres float64) (map[int]float64, map[int]int) {
	distancesMetres := map[int]float64{startNode: startingDistanceMetres}
	previousNodes := make(map[int]int)
	queue := priorityQueue{{node: startNode, distanceMetres: startingDistanceMetres}}
	heap.Init(&queue)
	for queue.Len() > 0 {
		current := heap.Pop(&queue).(queueItem)
		if current.distanceMetres > distancesMetres[current.node] {
			continue
		}
		if current.distanceMetres > maximumDistanceMetres {
			break
		}
		if _, targetFound := targetNodes[current.node]; targetFound {
			delete(targetNodes, current.node)
			if len(targetNodes) == 0 {
				break
			}
		}
		for _, next := range service.nodes[current.node].edges {
			distanceMetres := current.distanceMetres + next.lengthMetres
			previousDistanceMetres, found := distancesMetres[next.to]
			if distanceMetres > maximumDistanceMetres || found && distanceMetres >= previousDistanceMetres {
				continue
			}
			distancesMetres[next.to] = distanceMetres
			previousNodes[next.to] = current.node
			heap.Push(&queue, queueItem{node: next.to, distanceMetres: distanceMetres})
		}
	}
	return distancesMetres, previousNodes
}

func (service *Service) pathToTarget(source, target candidate, startNode int, distancesMetres map[int]float64, previousNodes map[int]int, maximumDistanceMetres float64) (pathResult, bool) {
	targetSegmentIndex, hasTargetSegment := target.segment.Get()
	if !hasTargetSegment {
		return pathResult{}, false
	}
	targetSegment := service.segments[targetSegmentIndex]
	distanceToStartMetres, found := distancesMetres[targetSegment.from]
	if !found {
		return pathResult{}, false
	}
	distanceMetres := distanceToStartMetres + target.fraction*targetSegment.lengthMetres
	if distanceMetres > maximumDistanceMetres {
		return pathResult{}, false
	}
	nodes, found := service.nodePath(startNode, targetSegment.from, previousNodes)
	if !found {
		return pathResult{}, false
	}
	path := make([]point, 0, len(nodes)+pathEndpointCount)
	path = append(path, source.position)
	path = append(path, nodes...)
	path = append(path, target.position)
	return pathResult{distanceMetres: distanceMetres, path: path}, true
}

func (service *Service) nodePath(start, end int, previousNodes map[int]int) ([]point, bool) {
	nodeIDs := []int{end}
	for current := end; current != start; {
		previous, found := previousNodes[current]
		if !found {
			return nil, false
		}
		current = previous
		nodeIDs = append(nodeIDs, current)
	}
	slices.Reverse(nodeIDs)
	path := make([]point, 0, len(nodeIDs))
	for _, nodeID := range nodeIDs {
		path = append(path, service.nodes[nodeID].position)
	}
	return path, true
}
