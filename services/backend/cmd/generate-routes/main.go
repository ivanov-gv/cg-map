// generate-routes derives backend route geometry from one published map-data package.
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/ivanov-gv/cg-map/services/backend/internal/service/streetpaths"
)

const (
	filePermissions      = 0o644
	directoryPermissions = 0o755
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
	documents, err := readSources(packageDirectory)
	if err != nil {
		return fmt.Errorf("readSources [directory='%s']: %w", packageDirectory, err)
	}
	roads, err := validateRoads(documents.roads)
	if err != nil {
		return fmt.Errorf("validateRoads [features=%d]: %w", len(documents.roads.Features), err)
	}
	streetService := streetpaths.NewService(mapStreets(roads))
	indexes := indexSources(documents.routes, documents.stops)
	validatedVariants, err := validateVariants(documents.routes.Variants, indexes, streetService)
	if err != nil {
		return fmt.Errorf("validateVariants [variantCount=%d]: %w", len(documents.routes.Variants), err)
	}
	variants := mapVariants(validatedVariants)
	sortVariants(variants)
	generated, err := generatedRoutes(version, variants)
	if err != nil {
		return fmt.Errorf("generatedRoutes [version='%s', variantCount=%d]: %w", version, len(variants), err)
	}
	outputDirectory := filepath.Dir(outputPath)
	if err := os.MkdirAll(outputDirectory, directoryPermissions); err != nil {
		return fmt.Errorf("os.MkdirAll [path='%s']: %w", outputDirectory, err)
	}
	if err := os.WriteFile(outputPath, generated, filePermissions); err != nil {
		return fmt.Errorf("os.WriteFile [path='%s']: %w", outputPath, err)
	}
	return nil
}
