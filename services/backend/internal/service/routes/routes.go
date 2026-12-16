// Package routes loads published transit route geometry and places positions on it.
package routes

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"math"

	"github.com/ivanov-gv/cg-map/services/backend/internal/service/geo"
)

const (
	routeToleranceMetres = 10.0
	minimumPathPoints    = 2
	coordinateCount      = 2
)

//go:embed routes.json
var embeddedRoutes []byte

type variant struct {
	Line     string
	EntityID string
	Path     []geo.Position
}

// Network is the immutable set of published route variants.
type Network struct{ variants []variant }

// Load returns the validated route network committed from the published map-data package.
func Load() (*Network, error) {
	network, err := Parse(embeddedRoutes)
	if err != nil {
		return nil, fmt.Errorf("Parse [source='routes.json']: %w", err)
	}
	return network, nil
}

// Parse builds a Network from the given JSON bytes (same format as the embedded routes.json).
func Parse(raw []byte) (*Network, error) {
	var file routeFile
	if err := json.Unmarshal(raw, &file); err != nil {
		return nil, fmt.Errorf("json.Unmarshal [data='routes.json']: %w", err)
	}
	variants := make([]variant, len(file.Variants))
	for index, encoded := range file.Variants {
		path, err := decodePath(encoded.Path)
		if err != nil {
			return nil, fmt.Errorf("decodePath [entityId='%s']: %w", encoded.EntityID, err)
		}
		positions := make([]geo.Position, len(path))
		for pathIndex, pair := range path {
			positions[pathIndex] = geo.Position{Longitude: pair[0], Latitude: pair[1]}
		}
		variants[index] = variant{Line: encoded.Line, EntityID: encoded.EntityID, Path: positions}
	}
	return &Network{variants: variants}, nil
}

func decodePath(raw json.RawMessage) ([][2]float64, error) {
	var pairs []json.RawMessage
	if err := json.Unmarshal(raw, &pairs); err != nil {
		return nil, fmt.Errorf("json.Unmarshal [field='path']: %w", err)
	}
	if len(pairs) < minimumPathPoints {
		return nil, fmt.Errorf("[pointCount=%d]: %w", len(pairs), ErrTooFewPathPoints)
	}
	path := make([][2]float64, len(pairs))
	for index, pair := range pairs {
		var coordinates []float64
		if err := json.Unmarshal(pair, &coordinates); err != nil {
			return nil, fmt.Errorf("json.Unmarshal [point=%d]: %w", index, err)
		}
		if len(coordinates) != coordinateCount {
			return nil, fmt.Errorf("[point=%d coordinateCount=%d]: %w", index, len(coordinates), ErrInvalidPathPoint)
		}
		path[index] = [2]float64{coordinates[0], coordinates[1]}
	}
	return path, nil
}

// Place returns the nearest point on a named route when it is within ten metres.
func (network *Network) Place(line string, point geo.Position) (geo.Position, bool) {
	closest, found := network.closest(line, point)
	return closest.position, found && closest.distanceMetres <= routeToleranceMetres
}

// Follow returns the shortest forward route stretch joining positions near the same named variant.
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

func projections(current variant, point geo.Position) []projection {
	var matches []projection
	lengthBeforeSegmentMetres := 0.0
	var nearest projection
	hasNearest := false
	for index := 0; index < len(current.Path)-1; index++ {
		candidate, segmentLengthMetres := projectSegment(current.Path[index], current.Path[index+1], point)
		candidate.atMetres += lengthBeforeSegmentMetres
		candidate.segment = index
		if candidate.distanceMetres <= routeToleranceMetres {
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
	east, north := geo.OffsetMetres(start, end)
	pointEast, pointNorth := geo.OffsetMetres(start, point)
	segmentLengthMetres := math.Hypot(east, north)
	fraction := 0.0
	if segmentLengthMetres > 0 {
		fraction = math.Max(0, math.Min(1, (pointEast*east+pointNorth*north)/(segmentLengthMetres*segmentLengthMetres)))
	}
	projected := geo.Move(start, east*fraction, north*fraction)
	return projection{position: projected, distanceMetres: geo.DistanceMetres(point, projected), atMetres: segmentLengthMetres * fraction}, segmentLengthMetres
}

func section(current variant, start, end projection) ([]geo.Position, float64) {
	path := []geo.Position{start.position}
	for index := start.segment + 1; index <= end.segment; index++ {
		if path[len(path)-1] != current.Path[index] {
			path = append(path, current.Path[index])
		}
	}
	if path[len(path)-1] != end.position {
		path = append(path, end.position)
	}
	return path, end.atMetres - start.atMetres
}
