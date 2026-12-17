package streetpaths

import (
	"math"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
)

const (
	metresPerDegree           = 111320 // The local flat projection uses a stable metres-per-degree scale.
	projectionLatitudeDegrees = 42.44  // The source roads are in this latitude band.
	degreesPerHalfCircle      = 180    // Convert the fixed projection latitude to radians.
)

type point struct {
	x float64
	y float64
}

func project(position geo.Position) point {
	longitudeScale := metresPerDegree * math.Cos(projectionLatitudeDegrees*math.Pi/degreesPerHalfCircle)
	return point{x: position.Longitude * longitudeScale, y: position.Latitude * metresPerDegree}
}

func unproject(position point) geo.Position {
	longitudeScale := metresPerDegree * math.Cos(projectionLatitudeDegrees*math.Pi/degreesPerHalfCircle)
	return geo.Position{Longitude: position.x / longitudeScale, Latitude: position.y / metresPerDegree}
}

func distanceMetres(start, end point) float64 {
	return math.Hypot(end.x-start.x, end.y-start.y)
}

func projectSegment(start, end, position point) (point, float64) {
	east := end.x - start.x
	north := end.y - start.y
	segmentLengthSquaredMetres := east*east + north*north
	fraction := 0.0
	if segmentLengthSquaredMetres > 0 {
		fraction = math.Max(0, math.Min(1, ((position.x-start.x)*east+(position.y-start.y)*north)/segmentLengthSquaredMetres))
	}
	return point{x: start.x + east*fraction, y: start.y + north*fraction}, fraction
}

func distanceFromSegmentMetres(position, start, end point) float64 {
	projected, _ := projectSegment(start, end, position)
	return distanceMetres(position, projected)
}
