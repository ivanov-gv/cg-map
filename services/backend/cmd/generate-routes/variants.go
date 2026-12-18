package main

import (
	"fmt"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/streetpaths"
)

// validatedVariant contains a route with its references resolved and path checked.
type validatedVariant struct {
	line     string
	entityID string
	path     []geo.Position
}

// buildVariants resolves source references and builds every generated street path.
func buildVariants(source []sourceVariant, indexes indexes, streetService *streetpaths.Service) ([]validatedVariant, error) {
	result := make([]validatedVariant, 0, len(source))
	for _, current := range source {
		validated, include, err := buildVariant(current, indexes, streetService)
		if err != nil {
			return nil, fmt.Errorf("buildVariant [entityId='%s']: %w", current.EntityID, err)
		}
		if include {
			result = append(result, validated)
		}
	}
	return result, nil
}

// buildVariant resolves one variant and reports whether its line should be generated.
func buildVariant(source sourceVariant, indexes indexes, streetService *streetpaths.Service) (validatedVariant, bool, error) {
	lineEntityID, found := indexes.directionLines[source.DirectionEntityID]
	if !found {
		return validatedVariant{}, false, fmt.Errorf("direction [entityId='%s']: %w", source.DirectionEntityID, ErrUnknownDirection)
	}
	number, found := indexes.lineNumbers[lineEntityID]
	if !found {
		return validatedVariant{}, false, fmt.Errorf("line [entityId='%s']: %w", lineEntityID, ErrUnknownLine)
	}
	if number == "" {
		return validatedVariant{}, false, nil
	}
	stops, err := resolveStops(source, indexes.positions)
	if err != nil {
		return validatedVariant{}, false, fmt.Errorf("resolveStops [variantId='%s', stops=%d]: %w", source.EntityID, len(source.Stops), err)
	}
	path, err := buildStreetPath(stops, streetService)
	if err != nil {
		return validatedVariant{}, false, fmt.Errorf("buildStreetPath [stops=%d]: %w", len(stops), err)
	}
	if err := validatePath(path); err != nil {
		return validatedVariant{}, false, fmt.Errorf("validatePath [points=%d]: %w", len(path), err)
	}
	return validatedVariant{line: number, entityID: source.EntityID, path: path}, true, nil
}

// resolveStops maps a variant's stop references to positions.
func resolveStops(source sourceVariant, positions map[string]geo.Position) ([]geo.Position, error) {
	stops := make([]geo.Position, 0, len(source.Stops))
	for stopIndex, raw := range source.Stops {
		position, err := validateRoutePoint(raw, positions)
		if err != nil {
			return nil, fmt.Errorf("validateRoutePoint [stopIndex=%d]: %w", stopIndex, err)
		}
		stops = append(stops, position)
	}
	return stops, nil
}

// buildStreetPath connects resolved stops through the street graph.
func buildStreetPath(stops []geo.Position, streetService *streetpaths.Service) ([]geo.Position, error) {
	if len(stops) < minimumRoutePathPoints {
		return nil, fmt.Errorf("stops [count=%d]: %w", len(stops), ErrTooFewPathPoints)
	}
	return streetService.Path(stops), nil
}
