// Package carparks decides which reported car park counts a person can trust.
package carparks

import (
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/samber/mo"
)

// Service decides whether a car park report is recent and reliable enough to share.
type Service struct{}

// NewService creates a car park service with the 60-second trust limit.
func NewService() *Service {
	return &Service{}
}

// TrustedFreeSpots returns None when the report cannot be trusted; otherwise it returns trusted counts, leaving unknown counts out; an empty map is a valid trusted answer.
func (s *Service) TrustedFreeSpots(report carpark.Report, now time.Time) mo.Option[carpark.TrustedFreeSpots] {
	trustedUntil := report.UpdatedAt.Add(trustedAgeLimit)
	if report.IsStale || now.After(trustedUntil) {
		return mo.None[carpark.TrustedFreeSpots]()
	}

	freeSpots := make(map[carpark.ID]int, len(report.CarParks))
	for _, reportedCarPark := range report.CarParks {
		freeSpotsCount, isKnown := reportedCarPark.FreeSpots.Get()
		if !isKnown {
			continue
		}
		freeSpots[reportedCarPark.ID] = freeSpotsCount
	}

	return mo.Some(carpark.TrustedFreeSpots{
		FreeSpots:    freeSpots,
		TrustedUntil: trustedUntil,
	})
}
