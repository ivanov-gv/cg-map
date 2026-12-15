// Command map-changes compares PMTiles archives and writes per-release tile change files.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/ivanov-gv/cg-map/services/backend/internal/client/pmtiles"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/mapchanges"
)

const outputDirectoryPermissions = 0o755
const outputFilePermissions = 0o644

var releaseNamePattern = regexp.MustCompile(`^montenegro-[0-9a-f]{16}$`)

func main() {
	newestPath := flag.String("newest", "", "newest PMTiles archive")
	outputDirectory := flag.String("output", "", "directory for changes JSON files")
	flag.Parse()

	err := run(*newestPath, *outputDirectory, flag.Args())
	if err != nil {
		log.Fatal(err)
	}
}

func run(newestPath, outputDirectory string, olderPaths []string) error {
	if newestPath == "" {
		return fmt.Errorf("-newest is required")
	}
	if outputDirectory == "" {
		return fmt.Errorf("-output is required")
	}
	err := validateReleaseName(newestPath)
	if err != nil {
		return err
	}
	for _, olderPath := range olderPaths {
		err = validateReleaseName(olderPath)
		if err != nil {
			return err
		}
	}

	newestArchive, err := pmtiles.Open(newestPath)
	if err != nil {
		return fmt.Errorf("open newest archive [%s]: %w", newestPath, err)
	}
	defer func() { _ = newestArchive.Close() }()

	newestName := archiveName(newestPath)
	newestHashes, err := mapchanges.CollectTileHashes(newestArchive)
	if err != nil {
		return fmt.Errorf("read newest archive [%s]: %w", newestName, err)
	}
	newest := newestRelease{
		name:            newestName,
		tileCompression: newestArchive.Header().TileCompression,
		hashes:          newestHashes,
	}

	for _, olderPath := range olderPaths {
		err := writeChanges(olderPath, outputDirectory, newest)
		if err != nil {
			return err
		}
	}
	return nil
}

// newestRelease contains the values reused while comparing every older archive.
type newestRelease struct {
	name            string
	tileCompression pmtiles.Compression
	hashes          mapchanges.TileHashes
}

func validateReleaseName(path string) error {
	name := archiveName(path)
	if !releaseNamePattern.MatchString(name) {
		return fmt.Errorf("invalid release name [%s]: must match montenegro-<16 lowercase hex>", filepath.Base(path))
	}
	return nil
}

func writeChanges(olderPath, outputDirectory string, newest newestRelease) error {
	olderName := archiveName(olderPath)
	if olderName == newest.name {
		return fmt.Errorf("older archive has the newest name [%s]", olderName)
	}
	olderArchive, err := pmtiles.Open(olderPath)
	if err != nil {
		return fmt.Errorf("open older archive [%s]: %w", olderPath, err)
	}
	defer func() { _ = olderArchive.Close() }()

	if olderArchive.Header().TileCompression != newest.tileCompression {
		return fmt.Errorf("compare [%s]: tile compression differs: older %s, newest %s", olderName, olderArchive.Header().TileCompression, newest.tileCompression)
	}

	olderHashes, err := mapchanges.CollectTileHashes(olderArchive)
	if err != nil {
		return fmt.Errorf("read older archive [%s]: %w", olderName, err)
	}
	changes, err := mapchanges.Compare(olderHashes, newest.hashes)
	if err != nil {
		return fmt.Errorf("compare [%s]: %w", olderName, err)
	}
	changes.From = olderName
	changes.To = newest.name

	newestTileCount := len(newest.hashes.IDsInOrder)
	if moreThanHalfChanged(len(changes.Changed), newestTileCount) {
		return removeStaleChangesFile(outputDirectory, olderName)
	}
	return writeChangesFile(outputDirectory, olderName, changes)
}

func moreThanHalfChanged(changedCount, newestTileCount int) bool {
	return changedCount*2 > newestTileCount
}

func removeStaleChangesFile(outputDirectory, olderName string) error {
	targetPath := filepath.Join(outputDirectory, olderName+".json")
	err := os.Remove(targetPath)
	if err == nil || errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return fmt.Errorf("remove stale changes file [%s]: %w", targetPath, err)
}

func writeChangesFile(outputDirectory, olderName string, changes mapchanges.Changes) error {
	data, err := json.Marshal(changes)
	if err != nil {
		return fmt.Errorf("marshal changes [%s]: %w", olderName, err)
	}
	err = os.MkdirAll(outputDirectory, outputDirectoryPermissions)
	if err != nil {
		return fmt.Errorf("create output directory [%s]: %w", outputDirectory, err)
	}

	targetPath := filepath.Join(outputDirectory, olderName+".json")
	temporaryFile, err := os.CreateTemp(outputDirectory, olderName+".*.json.tmp")
	if err != nil {
		return fmt.Errorf("create temporary file [%s]: %w", targetPath, err)
	}
	temporaryPath := temporaryFile.Name()
	// Remove the temporary file when the write or rename fails.
	writeSucceeded := false
	defer func() {
		if !writeSucceeded {
			_ = os.Remove(temporaryPath)
		}
	}()

	_, err = temporaryFile.Write(data)
	if err != nil {
		_ = temporaryFile.Close()
		return fmt.Errorf("write temporary file [%s]: %w", temporaryPath, err)
	}
	err = temporaryFile.Close()
	if err != nil {
		return fmt.Errorf("close temporary file [%s]: %w", temporaryPath, err)
	}
	err = os.Chmod(temporaryPath, outputFilePermissions)
	if err != nil {
		return fmt.Errorf("chmod temporary file [%s]: %w", temporaryPath, err)
	}
	err = os.Rename(temporaryPath, targetPath)
	if err != nil {
		return fmt.Errorf("rename temporary file [%s]: %w", targetPath, err)
	}
	writeSucceeded = true
	return nil
}

func archiveName(path string) string {
	baseName := filepath.Base(path)
	return strings.TrimSuffix(baseName, ".pmtiles")
}
