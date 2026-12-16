// generate-routes derives backend route geometry from one published map-data package.
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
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
