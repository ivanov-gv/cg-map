package streetpaths

import (
	"math"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
)

const (
	gridCellMetres      = 100 // Three cells cover the 60 m candidate radius.
	segmentSampleMetres = 50  // Samples keep long segments indexed across every nearby grid cell.
)

type gridCell struct {
	x int
	y int
}

func (service *Service) addSegment(start, end geo.Position, nodeIDs map[geo.Position]int) {
	startPoint := project(start)
	endPoint := project(end)
	lengthMetres := distanceMetres(startPoint, endPoint)
	if lengthMetres == 0 {
		return
	}
	from := service.node(start, startPoint, nodeIDs)
	to := service.node(end, endPoint, nodeIDs)
	segmentIndex := len(service.segments)
	service.segments = append(service.segments, segment{from: from, to: to, lengthMetres: lengthMetres})
	service.nodes[from].edges = append(service.nodes[from].edges, edge{to: to, lengthMetres: lengthMetres})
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
	sampleCount := int(math.Ceil(current.lengthMetres / segmentSampleMetres))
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

func cellFor(position point) gridCell {
	return gridCell{x: int(math.Floor(position.x / gridCellMetres)), y: int(math.Floor(position.y / gridCellMetres))}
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
