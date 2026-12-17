package epodgorica

import "fmt"

// validateCarParksResponse checks the provider envelope before it is mapped.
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
	if err := validateCarParkLots(response.Data.Lots); err != nil {
		return fmt.Errorf("validateCarParkLots [lots=%d]: %w", len(response.Data.Lots), err)
	}
	return nil
}

// validateCarParkLots checks lot identity and free-spot counts.
func validateCarParkLots(lots []carParkLot) error {
	seenIDs := make(map[int64]struct{}, len(lots))
	for _, lot := range lots {
		if lot.ID <= 0 {
			return fmt.Errorf("car park [id=%d]: ID must be positive: %w", lot.ID, ErrCarParksInvalidAnswer)
		}
		if _, exists := seenIDs[lot.ID]; exists {
			return fmt.Errorf("car park [id=%d]: duplicate ID: %w", lot.ID, ErrCarParksInvalidAnswer)
		}
		if lot.FreeSpots != nil && *lot.FreeSpots < 0 {
			return fmt.Errorf("car park [id=%d, freeSpots=%d]: %w", lot.ID, *lot.FreeSpots, ErrCarParksInvalidAnswer)
		}
		seenIDs[lot.ID] = struct{}{}
	}
	return nil
}
