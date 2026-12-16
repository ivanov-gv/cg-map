package epodgorica

import (
	"fmt"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/samber/mo"
)

// fromCarParksResponse validates and maps one provider car park response.
func fromCarParksResponse(response carParksResponse) (carpark.Report, error) {
	if err := validateCarParksResponse(response); err != nil {
		return carpark.Report{}, fmt.Errorf("validateCarParksResponse: %w", err)
	}
	carParks, err := fromCarParkLots(response.Data.Lots)
	if err != nil {
		return carpark.Report{}, fmt.Errorf("fromCarParkLots [lots=%d]: %w", len(response.Data.Lots), err)
	}

	return carpark.Report{
		UpdatedAt: *response.Data.UpdatedAt,
		IsStale:   *response.Data.IsStale,
		CarParks:  carParks,
	}, nil
}

// validateCarParksResponse checks required fields and the provider lot-count limit.
func validateCarParksResponse(response carParksResponse) error {
	if !response.Success {
		return fmt.Errorf("car park response [success=%t]: %w", response.Success, ErrCarParksNotSuccessful)
	}
	if response.Data == nil {
		return fmt.Errorf("car park response [data=missing]: %w", ErrCarParksInvalidAnswer)
	}
	if response.Data.UpdatedAt == nil {
		return fmt.Errorf("car park response [updatedAt=missing]: %w", ErrCarParksInvalidAnswer)
	}
	if response.Data.IsStale == nil {
		return fmt.Errorf("car park response [isStale=missing]: %w", ErrCarParksInvalidAnswer)
	}
	if response.Data.Lots == nil {
		return fmt.Errorf("car park response [lots=missing]: %w", ErrCarParksInvalidAnswer)
	}
	if len(response.Data.Lots) > maxCarParkLots {
		return fmt.Errorf("car park response [lots=%d]: %w", len(response.Data.Lots), ErrCarParksTooManyLots)
	}
	return nil
}

// fromCarParkLots validates lot identities and maps provider counts to domain options.
func fromCarParkLots(lots []carParkLot) ([]carpark.CarPark, error) {
	seenIDs := make(map[int64]struct{}, len(lots))
	carParks := make([]carpark.CarPark, 0, len(lots))
	for _, lot := range lots {
		if lot.ID <= 0 {
			return nil, fmt.Errorf("car park [id=%d]: ID must be positive: %w", lot.ID, ErrCarParksInvalidAnswer)
		}
		if _, exists := seenIDs[lot.ID]; exists {
			return nil, fmt.Errorf("car park [id=%d]: duplicate ID: %w", lot.ID, ErrCarParksInvalidAnswer)
		}
		if lot.FreeSpots != nil && *lot.FreeSpots < 0 {
			return nil, fmt.Errorf("car park [id=%d, freeSpots=%d]: %w", lot.ID, *lot.FreeSpots, ErrCarParksInvalidAnswer)
		}
		seenIDs[lot.ID] = struct{}{}

		freeSpots := mo.PointerToOption(lot.FreeSpots)
		carParks = append(carParks, carpark.CarPark{ID: carpark.ID(lot.ID), FreeSpots: freeSpots})
	}
	return carParks, nil
}
