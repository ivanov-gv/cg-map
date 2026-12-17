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

func (a *app) run(previousPath, newestPath, outputDirectory string, arguments []string) error {
	if err := validateInputs(previousPath, newestPath, outputDirectory, arguments); err != nil {
		return fmt.Errorf("validateInputs [previousPath='%s', newestPath='%s', outputDirectory='%s', arguments=%d]: %w", previousPath, newestPath, outputDirectory, len(arguments), err)
	}

	previousArchive, newestArchive, err := openArchives(previousPath, newestPath)
	if err != nil {
		return fmt.Errorf("openArchives [previousPath='%s', newestPath='%s']: %w", previousPath, newestPath, err)
	}
	defer func() { _ = previousArchive.Close() }()
	defer func() { _ = newestArchive.Close() }()

	if err := validateTileCompression(previousArchive, newestArchive); err != nil {
		return fmt.Errorf("validateTileCompression [previousPath='%s', newestPath='%s']: %w", previousPath, newestPath, err)
	}
	previousHashes, newestHashes, err := a.collectTileHashes(previousArchive, newestArchive, previousPath, newestPath)
	if err != nil {
		return fmt.Errorf("a.collectTileHashes [previousPath='%s', newestPath='%s']: %w", previousPath, newestPath, err)
	}
	changes, err := a.mapChangesService.Compare(previousHashes, newestHashes)
	if err != nil {
		return fmt.Errorf("mapchanges.Service.Compare [previous='%s', newest='%s']: %w", releaseName(previousPath), releaseName(newestPath), err)
	}

	previousName := releaseName(previousPath)
	newestName := releaseName(newestPath)
	changes.From = previousName
	changes.To = newestName
	newestTileCount := len(newestHashes.IDsInOrder)
	if moreThanHalfChanged(len(changes.Changed), newestTileCount) {
		if err := removeStaleChangesFile(outputDirectory, previousName); err != nil {
			return fmt.Errorf("removeStaleChangesFile [directory='%s', release='%s']: %w", outputDirectory, previousName, err)
		}
		return nil
	}
	if err := writeChangesFile(outputDirectory, previousName, changes); err != nil {
		return fmt.Errorf("writeChangesFile [directory='%s', release='%s']: %w", outputDirectory, previousName, err)
	}
	return nil
}

func validateInputs(previousPath, newestPath, outputDirectory string, arguments []string) error {
	if previousPath == "" {
		return fmt.Errorf("flag [name='-previous']: %w", ErrMissingFlag)
	}
	if newestPath == "" {
		return fmt.Errorf("flag [name='-newest']: %w", ErrMissingFlag)
	}
	if outputDirectory == "" {
		return fmt.Errorf("flag [name='-output']: %w", ErrMissingFlag)
	}
	if len(arguments) > 0 {
		return fmt.Errorf("arguments [count=%d]: %w", len(arguments), ErrUnexpectedArguments)
	}
	if err := validateReleaseName(previousPath); err != nil {
		return fmt.Errorf("validateReleaseName [previousPath='%s']: %w", previousPath, err)
	}
	if err := validateReleaseName(newestPath); err != nil {
		return fmt.Errorf("validateReleaseName [newestPath='%s']: %w", newestPath, err)
	}
	previousName := releaseName(previousPath)
	newestName := releaseName(newestPath)
	if previousName == newestName {
		return fmt.Errorf("release names [previous='%s', newest='%s']: %w", previousName, newestName, ErrSameReleaseName)
	}
	return nil
}

func openArchives(previousPath, newestPath string) (*pmtiles.Archive, *pmtiles.Archive, error) {
	previousArchive, err := pmtiles.Open(previousPath)
	if err != nil {
		return nil, nil, fmt.Errorf("pmtiles.Open [previousPath='%s']: %w", previousPath, err)
	}
	newestArchive, err := pmtiles.Open(newestPath)
	if err != nil {
		_ = previousArchive.Close()
		return nil, nil, fmt.Errorf("pmtiles.Open [newestPath='%s']: %w", newestPath, err)
	}
	return previousArchive, newestArchive, nil
}

func validateTileCompression(previousArchive, newestArchive *pmtiles.Archive) error {
	previousCompression := previousArchive.Header().TileCompression
	newestCompression := newestArchive.Header().TileCompression
	if previousCompression != newestCompression {
		return fmt.Errorf("tile compression [previous='%s', newest='%s']: %w", previousCompression, newestCompression, ErrDifferentTileCompression)
	}
	return nil
}

func (a *app) collectTileHashes(previousArchive, newestArchive *pmtiles.Archive, previousPath, newestPath string) (mapchange.TileHashes, mapchange.TileHashes, error) {
	previousHashes, err := a.mapChangesService.CollectTileHashes(previousArchive)
	if err != nil {
		return mapchange.TileHashes{}, mapchange.TileHashes{}, fmt.Errorf("mapchanges.Service.CollectTileHashes [previousPath='%s']: %w", previousPath, err)
	}
	newestHashes, err := a.mapChangesService.CollectTileHashes(newestArchive)
	if err != nil {
		return mapchange.TileHashes{}, mapchange.TileHashes{}, fmt.Errorf("mapchanges.Service.CollectTileHashes [newestPath='%s']: %w", newestPath, err)
	}
	return previousHashes, newestHashes, nil
}

func validateReleaseName(path string) error {
	name := releaseName(path)
	if !releaseNamePattern.MatchString(name) {
		return fmt.Errorf("release name [name='%s']: %w", filepath.Base(path), ErrInvalidReleaseName)
	}
	return nil
}

func moreThanHalfChanged(changedCount, newestTileCount int) bool {
	return changedCount*2 > newestTileCount
}

func removeStaleChangesFile(outputDirectory, previousName string) error {
	targetPath := filepath.Join(outputDirectory, previousName+".json")
	err := os.Remove(targetPath)
	if err == nil || errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return fmt.Errorf("os.Remove [path='%s']: %w", targetPath, err)
}

func writeChangesFile(outputDirectory, previousName string, changes mapchange.Changes) error {
	document := toChangesDocument(changes)
	data, err := json.Marshal(document)
	if err != nil {
		return fmt.Errorf("json.Marshal [release='%s']: %w", previousName, err)
	}
	err = os.MkdirAll(outputDirectory, outputDirectoryPermissions)
	if err != nil {
		return fmt.Errorf("os.MkdirAll [directory='%s', permissions=%#o]: %w", outputDirectory, outputDirectoryPermissions, err)
	}

	temporaryPattern := previousName + ".*.json.tmp"
	targetPath := filepath.Join(outputDirectory, previousName+".json")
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

func releaseName(path string) string {
	baseName := filepath.Base(path)
	return strings.TrimSuffix(baseName, ".pmtiles")
}
