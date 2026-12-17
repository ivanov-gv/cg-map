package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

func readVersion(directory string) (string, error) {
	path := filepath.Join(directory, "package.json")
	var manifest packageManifest
	if err := readJSON(path, &manifest); err != nil {
		return "", fmt.Errorf("readJSON [path='%s']: %w", path, err)
	}
	return manifest.Version, nil
}

// readSources decodes the route, stop and road documents from a map-data package.
func readSources(directory string) (sourceDocuments, error) {
	var documents sourceDocuments
	routesPath := filepath.Join(directory, "sources/transit-routes.json")
	if err := readJSON(routesPath, &documents.routes); err != nil {
		return sourceDocuments{}, fmt.Errorf("readJSON [path='%s']: %w", routesPath, err)
	}
	stopsPath := filepath.Join(directory, "sources/transport-stops.geojson")
	if err := readJSON(stopsPath, &documents.stops); err != nil {
		return sourceDocuments{}, fmt.Errorf("readJSON [path='%s']: %w", stopsPath, err)
	}
	roadsPath := filepath.Join(directory, "sources/roads.geojson")
	if err := readJSON(roadsPath, &documents.roads); err != nil {
		return sourceDocuments{}, fmt.Errorf("readJSON [path='%s']: %w", roadsPath, err)
	}
	return documents, nil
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
