// Package carparks decides which reported car park counts and metadata a person can trust.
package carparks

import (
	"strings"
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

// Normalize clears unusable names and positions, preserving counts and the caller's slice.
func (s *Service) Normalize(report carpark.Report) carpark.Report {
	if report.CarParks == nil {
		return report
	}

	normalizedCarParks := make([]carpark.CarPark, 0, len(report.CarParks))
	for _, reportedCarPark := range report.CarParks {
		reportedCarPark.Name = normalizedName(reportedCarPark.Name)
		reportedCarPark.Position = normalizedPosition(reportedCarPark.Position)
		normalizedCarParks = append(normalizedCarParks, reportedCarPark)
	}
	report.CarParks = normalizedCarParks
	return report
}

// TrustedFreeSpots returns None when the report cannot be trusted.
// Unknown counts are left out, so an empty map is a valid trusted answer.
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
			Name:      reportedCarPark.Name,
			Position:  reportedCarPark.Position,
		}
	}

	return mo.Some(carpark.TrustedFreeSpots{
		CarParks:     trustedCarParks,
		TrustedUntil: trustedUntil,
	})
}

func normalizedName(reportedName mo.Option[string]) mo.Option[string] {
	name, hasName := reportedName.Get()
	if !hasName || name == "" || strings.ContainsRune(name, '\x00') || utf8.RuneCountInString(name) > maxNameCharacters {
		return mo.None[string]()
	}
	return mo.Some(name)
}

func normalizedPosition(reportedPosition mo.Option[geo.Position]) mo.Option[geo.Position] {
	position, hasPosition := reportedPosition.Get()
	if !hasPosition || !region.Contains(position) {
		return mo.None[geo.Position]()
	}
	return mo.Some(position)
}
