package main

import (
	"encoding/json"
	"fmt"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/streetpaths"
	"github.com/samber/lo"
)

const (
	minimumStreetPathPoints  = 2
	minimumRoutePathPoints   = 2
	roadPointCoordinateCount = 2
	turnCoordinateCount      = 2
)

// validatedRoad contains decoded coordinate pairs for a drivable road.
type validatedRoad struct {
	coordinates [][]float64
	properties  roadProperties
}

// validatedVariant contains a route with its references resolved and path checked.
type validatedVariant struct {
	line     string
	entityID string
	path     []geo.Position
}

// validateRoads returns included roads with decoded and checked coordinates.
func validateRoads(source sourceRoads) ([]validatedRoad, error) {
	var result []validatedRoad
	for featureIndex, feature := range source.Features {
		isLineString := feature.Geometry.Type == "LineString"
		isExcludedKind := excludedStreetKind(feature.Properties.Kind)
		isMotorVehicleProhibited := feature.Properties.MotorVehicle == "no"
		if !isLineString || isExcludedKind || isMotorVehicleProhibited {
			continue
		}
		var coordinates [][]float64
		if err := json.Unmarshal(feature.Geometry.Coordinates, &coordinates); err != nil {
			return nil, fmt.Errorf("json.Unmarshal [roadFeature=%d, field='coordinates']: %w", featureIndex, err)
		}
		for pointIndex, coordinate := range coordinates {
			if len(coordinate) < roadPointCoordinateCount {
				return nil, fmt.Errorf("road point [featureIndex=%d, pointIndex=%d, coordinates=%d]: %w", featureIndex, pointIndex, len(coordinate), ErrTooFewRoadPointCoordinates)
			}
		}
		if len(coordinates) < minimumStreetPathPoints {
			continue
		}
		result = append(result, validatedRoad{coordinates: coordinates, properties: feature.Properties})
	}
	return result, nil
}

// validateVariants resolves source references and checks every generated street path.
func validateVariants(source []sourceVariant, indexes indexes, streetService *streetpaths.Service) ([]validatedVariant, error) {
	result := make([]validatedVariant, 0, len(source))
	for _, current := range source {
		validated, include, err := validateVariant(current, indexes, streetService)
		if err != nil {
			return nil, fmt.Errorf("validateVariant [entityId='%s']: %w", current.EntityID, err)
		}
		if include {
			result = append(result, validated)
		}
	}
	return result, nil
}

// validateVariant resolves one variant and reports whether its line should be generated.
func validateVariant(source sourceVariant, indexes indexes, streetService *streetpaths.Service) (validatedVariant, bool, error) {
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

// validatePath checks that a generated path has at least two positions.
func validatePath(path []geo.Position) error {
	if len(path) < minimumRoutePathPoints {
		return fmt.Errorf("path [points=%d]: %w", len(path), ErrTooFewPathPoints)
	}
	return nil
}

// validateRoutePoint resolves a stop ID or decodes a turn coordinate pair.
func validateRoutePoint(raw json.RawMessage, positions map[string]geo.Position) (geo.Position, error) {
	var identifier string
	if err := json.Unmarshal(raw, &identifier); err == nil {
		position, found := positions[identifier]
		if !found {
			return geo.Position{}, fmt.Errorf("stop [entityId='%s']: %w", identifier, ErrUnknownStop)
		}
		return position, nil
	}
	var turn struct {
		Turn json.RawMessage `json:"turn"`
	}
	if err := json.Unmarshal(raw, &turn); err != nil {
		return geo.Position{}, fmt.Errorf("json.Unmarshal [routePoint='%s']: %w", raw, err)
	}
	if len(turn.Turn) == 0 {
		return geo.Position{}, fmt.Errorf("route point [value='%s']: %w", raw, ErrInvalidRoutePoint)
	}
	var coordinates []float64
	if err := json.Unmarshal(turn.Turn, &coordinates); err != nil {
		return geo.Position{}, fmt.Errorf("json.Unmarshal [field='turn']: %w", err)
	}
	if len(coordinates) != turnCoordinateCount {
		return geo.Position{}, fmt.Errorf("turn [coordinates=%d]: %w", len(coordinates), ErrInvalidTurnCoordinates)
	}
	longitude, _ := lo.First(coordinates)
	latitude, _ := lo.Last(coordinates)
	return geo.Position{Longitude: longitude, Latitude: latitude}, nil
}

// excludedStreetKind reports road kinds that buses cannot drive on.
func excludedStreetKind(kind string) bool {
	switch kind {
	case "pedestrian", "footway", "path", "track", "cycleway", "steps":
		return true
	default:
		return false
	}
}
