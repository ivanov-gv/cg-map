// generate-routes derives backend route geometry from one published map-data package.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"go/format"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/route"
)

const (
	filePermissions      = 0o644
	directoryPermissions = 0o755
	minimumPathPoints    = 2
	coordinateCount      = 2
)

func main() {
	packageDirectory := flag.String("package", "", "installed @ivanov-gv/map-data package")
	outputPath := flag.String("output", "", "output Go routes source")
	flag.Parse()
	if err := run(*packageDirectory, *outputPath); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(packageDirectory, outputPath string) error {
	if packageDirectory == "" || outputPath == "" {
		return fmt.Errorf("flags [package='%s', output='%s']: %w", packageDirectory, outputPath, ErrMissingFlags)
	}
	version, err := readVersion(packageDirectory)
	if err != nil {
		return fmt.Errorf("readVersion [directory='%s']: %w", packageDirectory, err)
	}
	if version == "0.0.0-dev" {
		return fmt.Errorf("map-data version [version='%s']: %w", version, ErrRepositoryMapDataVersion)
	}
	variants, err := build(packageDirectory)
	if err != nil {
		return fmt.Errorf("build [directory='%s']: %w", packageDirectory, err)
	}
	source, err := generatedSource(version, variants)
	if err != nil {
		return fmt.Errorf("generatedSource [version='%s', variantCount=%d]: %w", version, len(variants), err)
	}
	outputDirectory := filepath.Dir(outputPath)
	if err := os.MkdirAll(outputDirectory, directoryPermissions); err != nil {
		return fmt.Errorf("os.MkdirAll [path='%s']: %w", outputDirectory, err)
	}
	if err := os.WriteFile(outputPath, source, filePermissions); err != nil {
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

func build(directory string) ([]route.Variant, error) {
	var source routes
	routesPath := filepath.Join(directory, "sources/transit-routes.json")
	if err := readJSON(routesPath, &source); err != nil {
		return nil, fmt.Errorf("readJSON [path='%s']: %w", routesPath, err)
	}
	var stopSource stops
	stopsPath := filepath.Join(directory, "sources/transport-stops.geojson")
	if err := readJSON(stopsPath, &stopSource); err != nil {
		return nil, fmt.Errorf("readJSON [path='%s']: %w", stopsPath, err)
	}
	indexes := indexSources(source, stopSource)
	variants, err := buildVariants(source.Variants, indexes)
	if err != nil {
		return nil, fmt.Errorf("buildVariants [variantCount=%d]: %w", len(source.Variants), err)
	}
	sortVariants(variants)
	return variants, nil
}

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
		var position geo.Position
		for coordinateIndex, coordinate := range current.Geometry.Coordinates {
			if coordinateIndex == 0 {
				position.Longitude = coordinate
				continue
			}
			position.Latitude = coordinate
		}
		result.positions[current.Properties.EntityID] = position
	}
	return result
}

func buildVariants(source []sourceVariant, indexes indexes) ([]route.Variant, error) {
	result := make([]route.Variant, 0, len(source))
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

func buildVariant(source sourceVariant, indexes indexes) (route.Variant, bool, error) {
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
		point, err := resolveStop(raw, indexes.positions)
		if err != nil {
			return route.Variant{}, false, fmt.Errorf("resolveStop [variantId='%s', stopIndex=%d]: %w", source.EntityID, stopIndex, err)
		}
		path = append(path, point)
	}
	if len(path) < minimumPathPoints {
		return route.Variant{}, false, fmt.Errorf("path [points=%d]: %w", len(path), ErrTooFewPathPoints)
	}
	return route.Variant{Line: number, EntityID: source.EntityID, Path: path}, true, nil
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
	if len(coordinates) != coordinateCount {
		return geo.Position{}, fmt.Errorf("turn [coordinates=%d]: %w", len(coordinates), ErrInvalidTurnCoordinates)
	}
	var position geo.Position
	for coordinateIndex, coordinate := range coordinates {
		if coordinateIndex == 0 {
			position.Longitude = coordinate
			continue
		}
		position.Latitude = coordinate
	}
	return position, nil
}

func sortVariants(variants []route.Variant) {
	sort.Slice(variants, func(left, right int) bool {
		if variants[left].Line == variants[right].Line {
			return variants[left].EntityID < variants[right].EntityID
		}
		return variants[left].Line < variants[right].Line
	})
}

func generatedSource(version string, variants []route.Variant) ([]byte, error) {
	var source strings.Builder
	source.WriteString("// Code generated by cmd/generate-routes; DO NOT EDIT.\n")
	source.WriteString("package routes\n\n")
	source.WriteString("import (\n\t\"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo\"\n")
	source.WriteString("\t\"github.com/ivanov-gv/cg-map/services/backend/internal/model/route\"\n)\n\n")
	fmt.Fprintf(&source, "const MapDataVersion = %q\n\nvar Variants = []route.Variant{\n", version)
	for _, variant := range variants {
		fmt.Fprintf(&source, "\t{Line: %q, EntityID: %q, Path: []geo.Position{\n", variant.Line, variant.EntityID)
		for _, position := range variant.Path {
			longitude := strconv.FormatFloat(position.Longitude, 'g', -1, 64)
			latitude := strconv.FormatFloat(position.Latitude, 'g', -1, 64)
			fmt.Fprintf(&source, "\t\t{Longitude: %s, Latitude: %s},\n", longitude, latitude)
		}
		source.WriteString("\t}},\n")
	}
	source.WriteString("}\n")
	formattedSource, err := format.Source([]byte(source.String()))
	if err != nil {
		return nil, fmt.Errorf("format.Source [path='gen/routes/routes.go']: %w", err)
	}
	return formattedSource, nil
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
