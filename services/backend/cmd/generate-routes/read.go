package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/route"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/streetpaths"
)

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
	var roadSource sourceRoads
	roadsPath := filepath.Join(directory, "sources/roads.geojson")
	if err := readJSON(roadsPath, &roadSource); err != nil {
		return nil, fmt.Errorf("readJSON [path='%s']: %w", roadsPath, err)
	}
	streets, err := buildStreets(roadSource)
	if err != nil {
		return nil, fmt.Errorf("buildStreets [features=%d]: %w", len(roadSource.Features), err)
	}
	streetService := streetpaths.NewService(streets)
	indexes := indexSources(source, stopSource)
	variants, err := buildVariants(source.Variants, indexes, streetService)
	if err != nil {
		return nil, fmt.Errorf("buildVariants [variantCount=%d]: %w", len(source.Variants), err)
	}
	sortVariants(variants)
	return variants, nil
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
