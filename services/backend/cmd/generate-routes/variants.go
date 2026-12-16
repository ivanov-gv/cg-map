package main

import (
	"encoding/json"
	"fmt"
	"math"
	"sort"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/route"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/streetpaths"
	"github.com/samber/lo"
)

const (
	minimumRoutePathPoints = 2
	turnCoordinateCount    = 2
	coordinateRounding     = 1_000_000
)

type indexes struct {
	lineNumbers    map[string]string
	directionLines map[string]string
	positions      map[string]geo.Position
}

func indexSources(source routes, stopSource stops) indexes {
	result := indexes{lineNumbers: map[string]string{}, directionLines: map[string]string{}, positions: map[string]geo.Position{}}
	for _, current := range source.Lines {
		result.lineNumbers[current.EntityID] = current.Number
	}
	for _, current := range source.Directions {
		result.directionLines[current.EntityID] = current.LineEntityID
	}
	for _, current := range stopSource.Features {
		coordinates := current.Geometry.Coordinates[:]
		longitude, _ := lo.First(coordinates)
		latitude, _ := lo.Last(coordinates)
		position := geo.Position{Longitude: longitude, Latitude: latitude}
		result.positions[current.Properties.EntityID] = position
	}
	return result
}

func buildVariants(source []sourceVariant, indexes indexes, streetService *streetpaths.Service) ([]route.Variant, error) {
	result := make([]route.Variant, 0, len(source))
	for _, current := range source {
		built, include, err := buildVariant(current, indexes, streetService)
		if err != nil {
			return nil, fmt.Errorf("buildVariant [entityId='%s']: %w", current.EntityID, err)
		}
		if include {
			result = append(result, built)
		}
	}
	return result, nil
}

func buildVariant(source sourceVariant, indexes indexes, streetService *streetpaths.Service) (route.Variant, bool, error) {
	lineEntityID, found := indexes.directionLines[source.DirectionEntityID]
	if !found {
		return route.Variant{}, false, fmt.Errorf("direction [entityId='%s']: %w", source.DirectionEntityID, ErrUnknownDirection)
	}
	number, found := indexes.lineNumbers[lineEntityID]
	if !found {
		return route.Variant{}, false, fmt.Errorf("line [entityId='%s']: %w", lineEntityID, ErrUnknownLine)
	}
	if number == "" {
		return route.Variant{}, false, nil
	}
	path := make([]geo.Position, 0, len(source.Stops))
	for stopIndex, raw := range source.Stops {
		position, err := resolveStop(raw, indexes.positions)
		if err != nil {
			return route.Variant{}, false, fmt.Errorf("resolveStop [variantId='%s', stopIndex=%d]: %w", source.EntityID, stopIndex, err)
		}
		path = append(path, position)
	}
	if len(path) < minimumRoutePathPoints {
		return route.Variant{}, false, fmt.Errorf("path [points=%d]: %w", len(path), ErrTooFewPathPoints)
	}
	derivedPath := streetService.Path(path)
	if len(derivedPath) < minimumRoutePathPoints {
		return route.Variant{}, false, fmt.Errorf("path [points=%d]: %w", len(derivedPath), ErrTooFewPathPoints)
	}
	for index, position := range derivedPath {
		derivedPath[index] = geo.Position{
			Longitude: math.Round(position.Longitude*coordinateRounding) / coordinateRounding,
			Latitude:  math.Round(position.Latitude*coordinateRounding) / coordinateRounding,
		}
	}
	return route.Variant{Line: number, EntityID: source.EntityID, Path: derivedPath}, true, nil
}

func resolveStop(raw json.RawMessage, positions map[string]geo.Position) (geo.Position, error) {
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

func sortVariants(variants []route.Variant) {
	sort.Slice(variants, func(left, right int) bool {
		if variants[left].Line == variants[right].Line {
			return variants[left].EntityID < variants[right].EntityID
		}
		return variants[left].Line < variants[right].Line
	})
}
