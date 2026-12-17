// Package region checks whether a WGS84 position lies inside the contract's Montenegro bounds.
package region

import (
	"math"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
)

// Montenegro bounding box shared by the live and vehicle contracts.
const (
	minLongitude = 17.8
	maxLongitude = 21.0
	minLatitude  = 41.3
	maxLatitude  = 44.1
)

// Contains reports whether position has finite coordinates inside the contract's Montenegro bounds.
func Contains(position geo.Position) bool {
	hasInvalidLongitude := math.IsNaN(position.Longitude) || math.IsInf(position.Longitude, 0)
	hasInvalidLatitude := math.IsNaN(position.Latitude) || math.IsInf(position.Latitude, 0)
	if hasInvalidLongitude || hasInvalidLatitude {
		return false
	}
	isWithinLongitude := position.Longitude >= minLongitude && position.Longitude <= maxLongitude
	isWithinLatitude := position.Latitude >= minLatitude && position.Latitude <= maxLatitude
	return isWithinLongitude && isWithinLatitude
}
