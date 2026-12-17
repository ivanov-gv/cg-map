package main

import (
	"encoding/json"
	"fmt"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/street"
	"github.com/samber/lo"
)

const (
	minimumStreetPathPoints  = 2
	roadPointCoordinateCount = 2
)

func buildStreets(source sourceRoads) ([]street.Street, error) {
	var result []street.Street
	for featureIndex, feature := range source.Features {
		if feature.Geometry.Type != "LineString" || excludedStreetKind(feature.Properties.Kind) || feature.Properties.MotorVehicle == "no" {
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
		path := lo.Map(coordinates, func(coordinate []float64, _ int) geo.Position {
			horizontalCoordinates := coordinate[:roadPointCoordinateCount]
			longitude, _ := lo.First(horizontalCoordinates)
			latitude, _ := lo.Last(horizontalCoordinates)
			return geo.Position{Longitude: longitude, Latitude: latitude}
		})
		oneWay := feature.Properties.OneWay
		result = append(result, street.Street{
			Path:       path,
			IsForward:  oneWay != "-1",
			IsBackward: oneWay != "yes" && oneWay != "true" && oneWay != "1",
		})
	}
	return result, nil
}

func excludedStreetKind(kind string) bool {
	switch kind {
	case "pedestrian", "footway", "path", "track", "cycleway", "steps":
		return true
	default:
		return false
	}
}
