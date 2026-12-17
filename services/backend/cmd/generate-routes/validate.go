package main

import (
	"encoding/json"
	"fmt"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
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
