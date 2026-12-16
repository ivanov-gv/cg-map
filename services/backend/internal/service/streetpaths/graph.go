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
	from   int
	to     int
	length float64
}

type edge struct {
	to     int
	length float64
}

type pathResult struct {
	distanceMetres float64
	path           []point
}

func (service *Service) pathsFrom(source candidate, targets []candidate, maximumDistance float64) map[int]pathResult {
	sourceSegment := service.segments[source.segment]
	results := service.directPaths(source, sourceSegment, targets)
	targetNodes := service.targetStartNodes(targets)
	if len(targetNodes) == 0 {
		return results
	}

	startNode := sourceSegment.to
	startingDistance := (1 - source.fraction) * sourceSegment.length
	distances, previousNodes := service.shortestDistances(startNode, startingDistance, targetNodes, maximumDistance)

	for targetIndex, target := range targets {
		path, found := service.pathToTarget(source, target, startNode, distances, previousNodes, maximumDistance)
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

func (service *Service) directPaths(source candidate, sourceSegment segment, targets []candidate) map[int]pathResult {
	results := make(map[int]pathResult)
	for targetIndex, target := range targets {
		if target.segment < 0 || source.segment != target.segment || target.fraction < source.fraction {
			continue
		}
		distanceMetres := (target.fraction - source.fraction) * sourceSegment.length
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
		if target.segment >= 0 {
			result[service.segments[target.segment].from] = struct{}{}
		}
	}
	return result
}

func (service *Service) shortestDistances(startNode int, startingDistance float64, targetNodes map[int]struct{}, maximumDistance float64) (map[int]float64, map[int]int) {
	distances := map[int]float64{startNode: startingDistance}
	previousNodes := make(map[int]int)
	queue := priorityQueue{{node: startNode, distance: startingDistance}}
	heap.Init(&queue)
	for queue.Len() > 0 {
		current := heap.Pop(&queue).(queueItem)
		if current.distance > distances[current.node] {
			continue
		}
		if current.distance > maximumDistance {
			break
		}
		if _, targetFound := targetNodes[current.node]; targetFound {
			delete(targetNodes, current.node)
			if len(targetNodes) == 0 {
				break
			}
		}
		for _, next := range service.nodes[current.node].edges {
			distanceMetres := current.distance + next.length
			previousDistance, found := distances[next.to]
			if distanceMetres > maximumDistance || found && distanceMetres >= previousDistance {
				continue
			}
			distances[next.to] = distanceMetres
			previousNodes[next.to] = current.node
			heap.Push(&queue, queueItem{node: next.to, distance: distanceMetres})
		}
	}
	return distances, previousNodes
}

func (service *Service) pathToTarget(source, target candidate, startNode int, distances map[int]float64, previousNodes map[int]int, maximumDistance float64) (pathResult, bool) {
	if target.segment < 0 {
		return pathResult{}, false
	}
	targetSegment := service.segments[target.segment]
	distanceToStart, found := distances[targetSegment.from]
	if !found {
		return pathResult{}, false
	}
	distanceMetres := distanceToStart + target.fraction*targetSegment.length
	if distanceMetres > maximumDistance {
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
