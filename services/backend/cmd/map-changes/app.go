package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/ivanov-gv/cg-map/services/backend/internal/client/pmtiles"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/mapchange"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/mapchanges"
)

const (
	outputDirectoryPermissions = 0o755
	outputFilePermissions      = 0o644
)

var releaseNamePattern = regexp.MustCompile(`^montenegro-[0-9a-f]{16}$`)

type app struct {
	mapChangesService *mapchanges.Service
}

func newApp() *app {
	return &app{mapChangesService: mapchanges.NewService()}
}

func (a *app) run(newestPath, outputDirectory string, olderPaths []string) error {
	if newestPath == "" {
		return fmt.Errorf("flag [name='-newest'] %w", ErrMissingFlag)
	}
	if outputDirectory == "" {
		return fmt.Errorf("flag [name='-output'] %w", ErrMissingFlag)
	}
	if err := validateReleaseNames(newestPath, olderPaths); err != nil {
		return fmt.Errorf("validateReleaseNames [newestPath='%s', older archives=%d]: %w", newestPath, len(olderPaths), err)
	}

	newestArchive, err := pmtiles.Open(newestPath)
	if err != nil {
		return fmt.Errorf("pmtiles.Open [path='%s']: %w", newestPath, err)
	}
	defer func() { _ = newestArchive.Close() }()

	newestName := archiveName(newestPath)
	newestHashes, err := a.mapChangesService.CollectTileHashes(newestArchive)
	if err != nil {
		return fmt.Errorf("mapchanges.Service.CollectTileHashes [path='%s']: %w", newestPath, err)
	}
	newest := newestRelease{
		name:            newestName,
		tileCompression: newestArchive.Header().TileCompression,
		hashes:          newestHashes,
	}

	for _, olderPath := range olderPaths {
		if err := a.writeChanges(olderPath, outputDirectory, newest); err != nil {
			return fmt.Errorf("a.writeChanges [path='%s']: %w", olderPath, err)
		}
	}
	return nil
}

type newestRelease struct {
	name            string
	tileCompression pmtiles.Compression
	hashes          mapchange.TileHashes
}

func validateReleaseName(path string) error {
	name := archiveName(path)
	if !releaseNamePattern.MatchString(name) {
		return fmt.Errorf("release name [%s]: %w", filepath.Base(path), ErrInvalidReleaseName)
	}
	return nil
}

// validateReleaseNames checks every archive name before the app opens any archive.
func validateReleaseNames(newestPath string, olderPaths []string) error {
	releasePaths := make([]string, 0, len(olderPaths)+1)
	releasePaths = append(releasePaths, newestPath)
	releasePaths = append(releasePaths, olderPaths...)
	for _, releasePath := range releasePaths {
		if err := validateReleaseName(releasePath); err != nil {
			return fmt.Errorf("validateReleaseName [path='%s']: %w", releasePath, err)
		}
	}
	return nil
}

func (a *app) writeChanges(olderPath, outputDirectory string, newest newestRelease) error {
	olderName := archiveName(olderPath)
	if olderName == newest.name {
		return fmt.Errorf("archive names [older='%s', newest='%s']: %w", olderName, newest.name, ErrSameReleaseName)
	}
	olderArchive, err := pmtiles.Open(olderPath)
	if err != nil {
		return fmt.Errorf("pmtiles.Open [path='%s']: %w", olderPath, err)
	}
	defer func() { _ = olderArchive.Close() }()

	olderCompression := olderArchive.Header().TileCompression
	if olderCompression != newest.tileCompression {
		return fmt.Errorf(
			"tile compression [older='%s', newest='%s']: %w",
			olderCompression, newest.tileCompression, ErrDifferentTileCompression,
		)
	}

	olderHashes, err := a.mapChangesService.CollectTileHashes(olderArchive)
	if err != nil {
		return fmt.Errorf("mapchanges.Service.CollectTileHashes [path='%s']: %w", olderPath, err)
	}
	changes, err := a.mapChangesService.Compare(olderHashes, newest.hashes)
	if err != nil {
		return fmt.Errorf("mapchanges.Service.Compare [older='%s', newest='%s']: %w", olderName, newest.name, err)
	}
	changes.From = olderName
	changes.To = newest.name

	newestTileCount := len(newest.hashes.IDsInOrder)
	if moreThanHalfChanged(len(changes.Changed), newestTileCount) {
		if err := removeStaleChangesFile(outputDirectory, olderName); err != nil {
			return fmt.Errorf("removeStaleChangesFile [directory='%s', release='%s']: %w", outputDirectory, olderName, err)
		}
		return nil
	}
	if err := writeChangesFile(outputDirectory, olderName, changes); err != nil {
		return fmt.Errorf("writeChangesFile [directory='%s', release='%s']: %w", outputDirectory, olderName, err)
	}
	return nil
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
	return fmt.Errorf("os.Remove [path='%s']: %w", targetPath, err)
}

func writeChangesFile(outputDirectory, olderName string, changes mapchange.Changes) error {
	document := toChangesDocument(changes)
	data, err := json.Marshal(document)
	if err != nil {
		return fmt.Errorf("json.Marshal [release='%s']: %w", olderName, err)
	}
	err = os.MkdirAll(outputDirectory, outputDirectoryPermissions)
	if err != nil {
		return fmt.Errorf("os.MkdirAll [directory='%s', permissions=%#o]: %w", outputDirectory, outputDirectoryPermissions, err)
	}

	temporaryPattern := olderName + ".*.json.tmp"
	targetPath := filepath.Join(outputDirectory, olderName+".json")
	temporaryFile, err := os.CreateTemp(outputDirectory, temporaryPattern)
	if err != nil {
		return fmt.Errorf("os.CreateTemp [directory='%s', pattern='%s']: %w", outputDirectory, temporaryPattern, err)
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
		return fmt.Errorf("temporaryFile.Write [path='%s', bytes=%d]: %w", temporaryPath, len(data), err)
	}
	err = temporaryFile.Close()
	if err != nil {
		return fmt.Errorf("temporaryFile.Close [path='%s']: %w", temporaryPath, err)
	}
	err = os.Chmod(temporaryPath, outputFilePermissions)
	if err != nil {
		return fmt.Errorf("os.Chmod [path='%s', permissions=%#o]: %w", temporaryPath, outputFilePermissions, err)
	}
	err = os.Rename(temporaryPath, targetPath)
	if err != nil {
		return fmt.Errorf("os.Rename [from='%s', to='%s']: %w", temporaryPath, targetPath, err)
	}
	writeSucceeded = true
	return nil
}

func archiveName(path string) string {
	baseName := filepath.Base(path)
	return strings.TrimSuffix(baseName, ".pmtiles")
}
