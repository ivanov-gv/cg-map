// generate-routes derives backend route geometry from one published map-data package.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
)

const (
	filePermissions   = 0o644
	minimumPathPoints = 2
	coordinateCount   = 2
)

func main() {
	packageDirectory := flag.String("package", "", "installed @ivanov-gv/map-data package")
	outputPath := flag.String("output", "", "output routes.json")
	flag.Parse()
	if err := run(*packageDirectory, *outputPath); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(packageDirectory, outputPath string) error {
	if packageDirectory == "" || outputPath == "" {
		return fmt.Errorf("[package='%s' output='%s']: %w", packageDirectory, outputPath, ErrMissingFlags)
	}
	version, err := readVersion(packageDirectory)
	if err != nil {
		return fmt.Errorf("readVersion [directory='%s']: %w", packageDirectory, err)
	}
	if version == "0.0.0-dev" {
		return fmt.Errorf("[version='%s']: %w", version, ErrRepositoryMapDataVersion)
	}
	result, err := build(packageDirectory, version)
	if err != nil {
		return fmt.Errorf("build [directory='%s']: %w", packageDirectory, err)
	}
	raw, err := json.Marshal(result)
	if err != nil {
		return fmt.Errorf("json.Marshal [value='routes']: %w", err)
	}
	if err := os.WriteFile(outputPath, append(raw, '\n'), filePermissions); err != nil {
		return fmt.Errorf("os.WriteFile [path='%s']: %w", outputPath, err)
	}
	return nil
}

func readVersion(directory string) (string, error) {
	path := filepath.Join(directory, "package.json")
	var manifest packageManifest
	if err := readJSON(path, &manifest); err != nil {
		return "", fmt.Errorf("readJSON [path='%s']: %w", path, err)
	}
	return manifest.Version, nil
}

func build(directory, version string) (output, error) {
	var source routes
	routesPath := filepath.Join(directory, "sources/transit-routes.json")
	if err := readJSON(routesPath, &source); err != nil {
		return output{}, fmt.Errorf("readJSON [path='%s']: %w", routesPath, err)
	}
	var stopSource stops
	stopsPath := filepath.Join(directory, "sources/transport-stops.geojson")
	if err := readJSON(stopsPath, &stopSource); err != nil {
		return output{}, fmt.Errorf("readJSON [path='%s']: %w", stopsPath, err)
	}
	indexes := indexSources(source, stopSource)
	variants, err := buildVariants(source.Variants, indexes)
	if err != nil {
		return output{}, fmt.Errorf("buildVariants [variantCount=%d]: %w", len(source.Variants), err)
	}
	sortVariants(variants)
	return output{MapDataVersion: version, Variants: variants}, nil
}

type indexes struct {
	lineNumbers    map[string]string
	directionLines map[string]string
	positions      map[string][2]float64
}

func indexSources(source routes, stopSource stops) indexes {
	result := indexes{lineNumbers: map[string]string{}, directionLines: map[string]string{}, positions: map[string][2]float64{}}
	for _, current := range source.Lines {
		result.lineNumbers[current.EntityID] = current.Number
	}
	for _, current := range source.Directions {
		result.directionLines[current.EntityID] = current.LineEntityID
	}
	for _, current := range stopSource.Features {
		result.positions[current.Properties.EntityID] = current.Geometry.Coordinates
	}
	return result
}

func buildVariants(source []sourceVariant, indexes indexes) ([]outputVariant, error) {
	result := make([]outputVariant, 0, len(source))
	for _, current := range source {
		built, include, err := buildVariant(current, indexes)
		if err != nil {
			return nil, fmt.Errorf("buildVariant [entityId='%s']: %w", current.EntityID, err)
		}
		if include {
			result = append(result, built)
		}
	}
	return result, nil
}

func buildVariant(source sourceVariant, indexes indexes) (outputVariant, bool, error) {
	lineEntityID, found := indexes.directionLines[source.DirectionEntityID]
	if !found {
		return outputVariant{}, false, fmt.Errorf("[directionEntityId='%s']: %w", source.DirectionEntityID, ErrUnknownDirection)
	}
	number, found := indexes.lineNumbers[lineEntityID]
	if !found {
		return outputVariant{}, false, fmt.Errorf("[lineEntityId='%s']: %w", lineEntityID, ErrUnknownLine)
	}
	if number == "" {
		return outputVariant{}, false, nil
	}
	path := make([][2]float64, 0, len(source.Stops))
	for stopIndex, raw := range source.Stops {
		point, err := resolveStop(raw, indexes.positions)
		if err != nil {
			return outputVariant{}, false, fmt.Errorf("resolveStop [variantId='%s' stopIndex=%d]: %w", source.EntityID, stopIndex, err)
		}
		path = append(path, point)
	}
	if len(path) < minimumPathPoints {
		return outputVariant{}, false, fmt.Errorf("[variantId='%s' pointCount=%d]: %w", source.EntityID, len(path), ErrTooFewPathPoints)
	}
	return outputVariant{Line: number, EntityID: source.EntityID, Path: path}, true, nil
}

func resolveStop(raw json.RawMessage, positions map[string][2]float64) ([2]float64, error) {
	var identifier string
	if err := json.Unmarshal(raw, &identifier); err == nil {
		point, found := positions[identifier]
		if !found {
			return [2]float64{}, fmt.Errorf("[stopId='%s']: %w", identifier, ErrUnknownStop)
		}
		return point, nil
	}
	var turn struct {
		Turn json.RawMessage `json:"turn"`
	}
	if err := json.Unmarshal(raw, &turn); err != nil {
		return [2]float64{}, fmt.Errorf("json.Unmarshal [routePoint='%s']: %w", raw, err)
	}
	if len(turn.Turn) == 0 {
		return [2]float64{}, fmt.Errorf("[routePoint='%s']: %w", raw, ErrInvalidRoutePoint)
	}
	var coordinates []float64
	if err := json.Unmarshal(turn.Turn, &coordinates); err != nil {
		return [2]float64{}, fmt.Errorf("json.Unmarshal [field='turn']: %w", err)
	}
	if len(coordinates) != coordinateCount {
		return [2]float64{}, fmt.Errorf("[coordinateCount=%d]: %w", len(coordinates), ErrInvalidTurnCoordinates)
	}
	return [2]float64{coordinates[0], coordinates[1]}, nil
}

func sortVariants(variants []outputVariant) {
	sort.Slice(variants, func(left, right int) bool {
		if variants[left].Line == variants[right].Line {
			return variants[left].EntityID < variants[right].EntityID
		}
		return variants[left].Line < variants[right].Line
	})
}

func readJSON(path string, value any) error {
	raw, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("os.ReadFile [path='%s']: %w", path, err)
	}
	if err := json.Unmarshal(raw, value); err != nil {
		return fmt.Errorf("json.Unmarshal [path='%s']: %w", path, err)
	}
	return nil
}
