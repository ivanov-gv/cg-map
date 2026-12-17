// Package main runs the Encore service and stores its shared live state in PostgreSQL.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"sync"

	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	backendLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	liveStorage "github.com/ivanov-gv/cg-map/services/backend/internal/storage/livestate"
	"github.com/samber/mo"
	"sdk.encore.dev/v2/storage/postgres"
)

var database = postgres.NewDatabase("live", postgres.DatabaseConfig{Migrations: "./migrations"})

// store caches one state version while PostgreSQL coordinates all instances.
type store struct {
	mutex          sync.Mutex
	version        int64
	state          modelLive.State
	invalidVersion mo.Option[int64]
}

// rowScanner is the shared Scan method of Encore query rows and transactions.
type rowScanner interface {
	Scan(dest ...any) error
}

var _ backendLive.Store = (*store)(nil)

// Load returns shared state, reading JSON only when the database version changes.
func (store *store) Load(ctx context.Context) (modelLive.Saved, error) {
	queryContext, cancel := context.WithTimeout(ctx, databaseOperationTimeout)
	defer cancel()

	cachedVersion, cachedState := store.cached()
	record, stateJSON, err := scanSaved(database.QueryRow(queryContext, `
		SELECT version, CASE WHEN version <> $1 THEN state END
		FROM live_state
		WHERE id = 1`, cachedVersion))
	if err != nil {
		return modelLive.Saved{}, fmt.Errorf("scanSaved [query='load live state']: %w", err)
	}
	if stateJSON == nil {
		if record.Version != cachedVersion {
			return modelLive.Saved{}, fmt.Errorf("live state [version=%d]: %w", record.Version, errStateMissing)
		}
		record.State = liveStorage.ToRecord(modelLive.Saved{State: cachedState}).State
	} else if err := json.Unmarshal(stateJSON, &record.State); err != nil {
		record.State = liveStorage.State{}
		store.logDecodeFailure(record.Version, err)
	}
	saved := liveStorage.FromRecord(record)
	store.remember(saved.Version, saved.State)
	return saved, nil
}

// Update applies change under a row lock and increments the version.
func (store *store) Update(ctx context.Context, change func(modelLive.State) modelLive.State) (modelLive.Saved, error) {
	queryContext, cancel := context.WithTimeout(ctx, databaseOperationTimeout)
	defer cancel()

	transaction, err := database.Begin(queryContext)
	if err != nil {
		return modelLive.Saved{}, fmt.Errorf(
			"database.Begin [timeout=%s]: %w",
			databaseOperationTimeout,
			err,
		)
	}
	defer func() { _ = transaction.Rollback() }()

	record, stateJSON, err := scanSaved(transaction.QueryRow(queryContext, `
		SELECT version, state
		FROM live_state
		WHERE id = 1
		FOR UPDATE`))
	if err != nil {
		return modelLive.Saved{}, fmt.Errorf("scanSaved [query='lock live state']: %w", err)
	}
	if err := json.Unmarshal(stateJSON, &record.State); err != nil {
		record.State = liveStorage.State{}
		store.logDecodeFailure(record.Version, err)
	}
	saved := liveStorage.FromRecord(record)
	updatedState := change(saved.State)
	if err := queryContext.Err(); err != nil {
		return modelLive.Saved{}, fmt.Errorf(
			"queryContext.Err [timeout=%s]: %w",
			databaseOperationTimeout,
			err,
		)
	}
	updatedVersion := record.Version + 1
	updatedRecord := liveStorage.ToRecord(modelLive.Saved{State: updatedState})
	encodedState, err := json.Marshal(updatedRecord.State)
	if err != nil {
		return modelLive.Saved{}, fmt.Errorf("json.Marshal [version=%d]: %w", updatedVersion, err)
	}
	_, err = transaction.Exec(queryContext, `
		UPDATE live_state
		SET version = $1, state = $2
		WHERE id = 1`, updatedVersion, encodedState)
	if err != nil {
		return modelLive.Saved{}, fmt.Errorf("transaction.Exec [version=%d]: %w", updatedVersion, err)
	}
	if err := transaction.Commit(); err != nil {
		return modelLive.Saved{}, fmt.Errorf("transaction.Commit [version=%d]: %w", updatedVersion, err)
	}
	store.remember(updatedVersion, updatedState)
	return modelLive.Saved{Version: updatedVersion, State: updatedState}, nil
}

// scanSaved reads the version and optional JSON state.
func scanSaved(row rowScanner) (liveStorage.Record, []byte, error) {
	var record liveStorage.Record
	var stateJSON []byte
	if err := row.Scan(&record.Version, &stateJSON); err != nil {
		return liveStorage.Record{}, nil, fmt.Errorf("row.Scan [version, stateJSON]: %w", err)
	}
	return record, stateJSON, nil
}

// cached returns the last state observed by this instance.
func (store *store) cached() (int64, modelLive.State) {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	return store.version, store.state
}

// remember advances the local cache without replacing a newer version.
func (store *store) remember(version int64, state modelLive.State) {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	if version <= store.version {
		return
	}
	store.version = version
	store.state = state
}

func (store *store) logDecodeFailure(version int64, decodeErr error) {
	if store.markInvalidVersion(version) {
		log.Printf("live state version %d: decode failed; using empty state: %v", version, decodeErr)
	}
}

func (store *store) markInvalidVersion(version int64) bool {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	invalidVersion, hasInvalidVersion := store.invalidVersion.Get()
	if hasInvalidVersion && invalidVersion == version {
		return false
	}
	store.invalidVersion = mo.Some(version)
	return true
}
