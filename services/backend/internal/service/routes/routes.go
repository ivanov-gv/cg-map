// Package routes places positions on published transit route geometry.
package routes

import (
	"math"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/route"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/geomath"
	"github.com/samber/lo"
)

const (
	routeToleranceMetres = 10.0
	segmentEndpointCount = 2
	// maxBendProjectionSpanMetres keeps projections around one bend (up to 34.6 m at 120 degrees within 10 m)
	// in one match, while splitting way-in and way-out projections for stops more than 17.5 m from a dead-end tip.
	maxBendProjectionSpanMetres = 35.0
)

// Network is the immutable set of published route variants.
type Network struct{ variants []route.Variant }

// NewNetwork returns an immutable network containing the supplied route variants.
func NewNetwork(variants []route.Variant) *Network {
	return &Network{variants: variants}
}

// Place returns the nearest point on a line when it is within ten metres.
func (network *Network) Place(line string, point geo.Position) (geo.Position, bool) {
	closest, found := network.closest(line, point)
	return closest.position, found && closest.distanceMetres <= routeToleranceMetres
}

// Follow returns the shortest forward route stretch joining positions near the same variant of a line.
func (network *Network) Follow(line string, origin, destination geo.Position, maxMetres float64) ([]geo.Position, bool) {
	var shortestPath []geo.Position
	shortestLengthMetres := math.Inf(1)
	for _, current := range network.variants {
		if current.Line != line {
			continue
		}
		for _, start := range projections(current, origin) {
			for _, end := range projections(current, destination) {
				if end.atMetres < start.atMetres {
					continue
				}
				path, lengthMetres := section(current, start, end)
				if lengthMetres <= maxMetres && lengthMetres < shortestLengthMetres {
					shortestPath, shortestLengthMetres = path, lengthMetres
				}
			}
		}
	}
	return shortestPath, shortestPath != nil
}

type projection struct {
	position       geo.Position
	distanceMetres float64
	// atMetres is the distance from the start of the variant to this projected point.
	atMetres float64
	// segment is the zero-based segment that contains this projected point.
	segment int
}

func (network *Network) closest(line string, point geo.Position) (projection, bool) {
	best := projection{distanceMetres: math.Inf(1)}
	found := false
	for _, current := range network.variants {
		if current.Line != line {
			continue
		}
		for _, candidate := range projections(current, point) {
			if candidate.distanceMetres < best.distanceMetres {
				best, found = candidate, true
			}
		}
	}
	return best, found
}

func projections(current route.Variant, point geo.Position) []projection {
	var matches []projection
	lengthBeforeSegmentMetres := 0.0
	var nearest projection
	hasNearest := false
	for segmentIndex, endpoints := range lo.Window(current.Path, segmentEndpointCount) {
		segmentStart, _ := lo.First(endpoints)
		segmentEnd, _ := lo.Last(endpoints)
		candidate, segmentLengthMetres := projectSegment(segmentStart, segmentEnd, point)
		candidate.atMetres += lengthBeforeSegmentMetres
		candidate.segment = segmentIndex
		if candidate.distanceMetres <= routeToleranceMetres {
			if hasNearest && candidate.atMetres-nearest.atMetres > maxBendProjectionSpanMetres {
				matches = append(matches, nearest)
				hasNearest = false
			}
			if !hasNearest || candidate.distanceMetres < nearest.distanceMetres {
				nearest = candidate
				hasNearest = true
			}
		} else if hasNearest {
			matches = append(matches, nearest)
			hasNearest = false
		}
		lengthBeforeSegmentMetres += segmentLengthMetres
	}
	if hasNearest {
		matches = append(matches, nearest)
	}
	return matches
}

func projectSegment(start, end, point geo.Position) (projection, float64) {
	east, north := geomath.OffsetMetres(start, end)
	pointEast, pointNorth := geomath.OffsetMetres(start, point)
	segmentLengthMetres := math.Hypot(east, north)
	fraction := 0.0
	if segmentLengthMetres > 0 {
		fraction = math.Max(0, math.Min(1, (pointEast*east+pointNorth*north)/(segmentLengthMetres*segmentLengthMetres)))
	}
	projected := geomath.Move(start, east*fraction, north*fraction)
	return projection{position: projected, distanceMetres: geomath.DistanceMetres(point, projected), atMetres: segmentLengthMetres * fraction}, segmentLengthMetres
}

func section(current route.Variant, start, end projection) ([]geo.Position, float64) {
	path := []geo.Position{start.position}
	lastPosition := start.position
	for positionIndex, position := range current.Path {
		if positionIndex <= start.segment || positionIndex > end.segment {
			continue
		}
		if lastPosition != position {
			path = append(path, position)
		}
		lastPosition = position
	}
	if lastPosition != end.position {
		path = append(path, end.position)
	}
	return path, end.atMetres - start.atMetres
}
