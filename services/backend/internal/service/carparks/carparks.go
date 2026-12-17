// Package carparks decides which reported car park counts and metadata a person can trust.
package carparks

import (
	"time"
	"unicode/utf8"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/region"
	"github.com/samber/mo"
)

// Service decides whether a car park report is recent and reliable enough to share.
type Service struct{}

// NewService creates a car park service with the 60-second trust limit.
func NewService() *Service {
	return &Service{}
}

// TrustedFreeSpots returns None when the report cannot be trusted.
// Unknown counts are left out, so an empty map is a valid trusted answer.
// An invalid name or out-of-region position is left out on its own without discarding the count.
func (s *Service) TrustedFreeSpots(report carpark.Report, now time.Time) mo.Option[carpark.TrustedFreeSpots] {
	trustedUntil := report.UpdatedAt.Add(trustedAgeLimit)
	if report.IsStale || now.After(trustedUntil) {
		return mo.None[carpark.TrustedFreeSpots]()
	}

	trustedCarParks := make(map[carpark.ID]carpark.TrustedCarPark, len(report.CarParks))
	for _, reportedCarPark := range report.CarParks {
		freeSpotsCount, isKnown := reportedCarPark.FreeSpots.Get()
		if !isKnown {
			continue
		}
		trustedCarParks[reportedCarPark.ID] = carpark.TrustedCarPark{
			FreeSpots: freeSpotsCount,
			Name:      trustedName(reportedCarPark.Name),
			Position:  trustedPosition(reportedCarPark.Position),
		}
	}

	return mo.Some(carpark.TrustedFreeSpots{
		CarParks:     trustedCarParks,
		TrustedUntil: trustedUntil,
	})
}

func trustedName(reportedName mo.Option[string]) mo.Option[string] {
	name, hasName := reportedName.Get()
	if !hasName || name == "" || utf8.RuneCountInString(name) > maxNameCharacters {
		return mo.None[string]()
	}
	return mo.Some(name)
}

func trustedPosition(reportedPosition mo.Option[geo.Position]) mo.Option[geo.Position] {
	position, hasPosition := reportedPosition.Get()
	if !hasPosition || !region.Contains(position) {
		return mo.None[geo.Position]()
	}
	return mo.Some(position)
}
