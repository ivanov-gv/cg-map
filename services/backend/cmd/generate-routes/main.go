// generate-routes derives backend route geometry from one published map-data package.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
)

const (
	filePermissions   = 0o644
	minimumPathPoints = 2
)

type routes struct {
	Lines      []line          `json:"lines"`
	Directions []direction     `json:"directions"`
	Variants   []sourceVariant `json:"variants"`
}

type line struct {
	EntityID string `json:"entityId"`
	Number   string `json:"number"`
}

type direction struct {
	EntityID     string `json:"entityId"`
	LineEntityID string `json:"lineEntityId"`
}

type sourceVariant struct {
	EntityID          string            `json:"entityId"`
	DirectionEntityID string            `json:"directionEntityId"`
	Stops             []json.RawMessage `json:"stops"`
}

type stops struct {
	Features []stopFeature `json:"features"`
}

type stopFeature struct {
	Geometry struct {
		Coordinates [2]float64 `json:"coordinates"`
	} `json:"geometry"`
	Properties struct {
		EntityID string `json:"entityId"`
	} `json:"properties"`
}

type output struct {
	MapDataVersion string          `json:"mapDataVersion"`
	Variants       []outputVariant `json:"variants"`
}

type outputVariant struct {
	Line     string       `json:"line"`
	EntityID string       `json:"entityId"`
	Path     [][2]float64 `json:"path"`
}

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
		return errors.New("-package and -output are required")
	}
	version, err := readVersion(packageDirectory)
	if err != nil {
		return err
	}
	if version == "0.0.0-dev" {
		return errors.New("refusing repository map-data version")
	}
	result, err := build(packageDirectory, version)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(result)
	if err != nil {
		return fmt.Errorf("encode output: %w", err)
	}
	if err := os.WriteFile(outputPath, append(raw, '\n'), filePermissions); err != nil {
		return fmt.Errorf("write output: %w", err)
	}
	return nil
}

func readVersion(directory string) (string, error) {
	var manifest struct {
		Version string `json:"version"`
	}
	if err := readJSON(filepath.Join(directory, "package.json"), &manifest); err != nil {
		return "", err
	}
	return manifest.Version, nil
}

func build(directory, version string) (output, error) {
	var source routes
	if err := readJSON(filepath.Join(directory, "sources/transit-routes.json"), &source); err != nil {
		return output{}, err
	}
	var stopSource stops
	if err := readJSON(filepath.Join(directory, "sources/transport-stops.geojson"), &stopSource); err != nil {
		return output{}, err
	}
	indexes := indexSources(source, stopSource)
	variants, err := buildVariants(source.Variants, indexes)
	if err != nil {
		return output{}, err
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
			return nil, err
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
		return outputVariant{}, false, fmt.Errorf("variant [key='%s']: unknown direction [key='%s']", source.EntityID, source.DirectionEntityID)
	}
	number, found := indexes.lineNumbers[lineEntityID]
	if !found {
		return outputVariant{}, false, fmt.Errorf("variant [key='%s']: unknown line [key='%s']", source.EntityID, lineEntityID)
	}
	if number == "" {
		return outputVariant{}, false, nil
	}
	path := make([][2]float64, 0, len(source.Stops))
	for _, raw := range source.Stops {
		point, err := resolveStop(raw, indexes.positions)
		if err != nil {
			return outputVariant{}, false, fmt.Errorf("variant [key='%s']: %w", source.EntityID, err)
		}
		path = append(path, point)
	}
	if len(path) < minimumPathPoints {
		return outputVariant{}, false, fmt.Errorf("variant [key='%s'] has fewer than two points", source.EntityID)
	}
	return outputVariant{Line: number, EntityID: source.EntityID, Path: path}, true, nil
}

func resolveStop(raw json.RawMessage, positions map[string][2]float64) ([2]float64, error) {
	var identifier string
	if err := json.Unmarshal(raw, &identifier); err == nil {
		point, found := positions[identifier]
		if !found {
			return [2]float64{}, fmt.Errorf("unknown stop [key='%s']", identifier)
		}
		return point, nil
	}
	var turn struct {
		Turn json.RawMessage `json:"turn"`
	}
	if err := json.Unmarshal(raw, &turn); err != nil || len(turn.Turn) == 0 {
		return [2]float64{}, errors.New("route point is neither a stop nor a turn")
	}
	var coordinates []float64
	if err := json.Unmarshal(turn.Turn, &coordinates); err != nil || len(coordinates) != 2 {
		return [2]float64{}, errors.New("turn is not two numbers")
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
		return fmt.Errorf("read %s: %w", path, err)
	}
	if err := json.Unmarshal(raw, value); err != nil {
		return fmt.Errorf("decode %s: %w", path, err)
	}
	return nil
}
