// Package geomath contains city-scale geometry calculations.
package geomath

import (
	"math"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
)

const (
	earthRadiusMetres = 6371008.8
	radiansPerDegree  = math.Pi / 180
	degreesPerCircle  = 360
)

// OffsetMetres returns how far point lies east and north of origin on a flat plane, fine at city scale.
func OffsetMetres(origin, point geo.Position) (east, north float64) {
	east = (point.Longitude - origin.Longitude) * radiansPerDegree * math.Cos(origin.Latitude*radiansPerDegree) * earthRadiusMetres
	north = (point.Latitude - origin.Latitude) * radiansPerDegree * earthRadiusMetres
	return east, north
}

// DistanceMetres returns the distance between two positions.
func DistanceMetres(from, to geo.Position) float64 {
	east, north := OffsetMetres(from, to)
	return math.Hypot(east, north)
}

// CompassDirection returns clockwise degrees from north in [0, 360).
func CompassDirection(from, to geo.Position) float64 {
	east, north := OffsetMetres(from, to)
	return math.Mod(math.Atan2(east, north)/radiansPerDegree+degreesPerCircle, degreesPerCircle)
}

// Move returns the position at the given east/north offsets from origin.
func Move(origin geo.Position, east, north float64) geo.Position {
	_, northAtDegree := OffsetMetres(origin, geo.Position{Longitude: origin.Longitude, Latitude: origin.Latitude + 1})
	eastAtDegree, _ := OffsetMetres(origin, geo.Position{Longitude: origin.Longitude + 1, Latitude: origin.Latitude})
	return geo.Position{
		Longitude: origin.Longitude + east/eastAtDegree,
		Latitude:  origin.Latitude + north/northAtDegree,
	}
}
