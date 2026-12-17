package main

import (
	"math"
	"sort"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/route"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/street"
	"github.com/samber/lo"
)

const coordinateRounding = 1_000_000

// indexes holds lookup tables used to validate route references.
type indexes struct {
	lineNumbers    map[string]string
	directionLines map[string]string
	positions      map[string]geo.Position
}

// indexSources builds lookups for line numbers, directions and stop positions.
func indexSources(source routes, stopSource stops) indexes {
	result := indexes{lineNumbers: map[string]string{}, directionLines: map[string]string{}, positions: map[string]geo.Position{}}
	for _, current := range source.Lines {
		result.lineNumbers[current.EntityID] = current.Number
	}
	for _, current := range source.Directions {
		result.directionLines[current.EntityID] = current.LineEntityID
	}
	for _, current := range stopSource.Features {
		coordinates := current.Geometry.Coordinates[:]
		longitude, _ := lo.First(coordinates)
		latitude, _ := lo.Last(coordinates)
		position := geo.Position{Longitude: longitude, Latitude: latitude}
		result.positions[current.Properties.EntityID] = position
	}
	return result
}

// mapStreets maps validated road coordinates and direction tags to street paths.
func mapStreets(source []validatedRoad) []street.Street {
	result := make([]street.Street, 0, len(source))
	for _, current := range source {
		path := lo.Map(current.coordinates, func(coordinate []float64, _ int) geo.Position {
			horizontalCoordinates := coordinate[:roadPointCoordinateCount]
			longitude, _ := lo.First(horizontalCoordinates)
			latitude, _ := lo.Last(horizontalCoordinates)
			return geo.Position{Longitude: longitude, Latitude: latitude}
		})
		oneWay := ""
		isOneWaySpecified := current.properties.OneWay != nil
		if isOneWaySpecified {
			oneWay = *current.properties.OneWay
		}
		isAgainst := oneWay == "-1"
		isAlong := oneWay == "yes" || oneWay == "true" || oneWay == "1"
		isOneWayKind := current.properties.Junction == "roundabout" ||
			current.properties.Kind == "motorway" ||
			current.properties.Kind == "motorway_link"
		if !isOneWaySpecified {
			isAlong = isOneWayKind
		}
		result = append(result, street.Street{Path: path, IsForward: !isAgainst, IsBackward: !isAlong})
	}
	return result
}

// mapVariants maps validated route paths to rounded backend variants.
func mapVariants(source []validatedVariant) []route.Variant {
	result := make([]route.Variant, 0, len(source))
	for _, current := range source {
		path := lo.Map(current.path, func(position geo.Position, _ int) geo.Position {
			return geo.Position{
				Longitude: math.Round(position.Longitude*coordinateRounding) / coordinateRounding,
				Latitude:  math.Round(position.Latitude*coordinateRounding) / coordinateRounding,
			}
		})
		result = append(result, route.Variant{Line: current.line, EntityID: current.entityID, Path: path})
	}
	return result
}

// sortVariants orders routes by line number and then variant identifier.
func sortVariants(variants []route.Variant) {
	sort.Slice(variants, func(left, right int) bool {
		if variants[left].Line == variants[right].Line {
			return variants[left].EntityID < variants[right].EntityID
		}
		return variants[left].Line < variants[right].Line
	})
}
