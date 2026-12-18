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
	saved, stateJSON, err := scanSaved(database.QueryRow(queryContext, `
		SELECT version, CASE WHEN version <> $1 THEN state END
		FROM live_state
		WHERE id = 1`, cachedVersion))
	if err != nil {
		return modelLive.Saved{}, fmt.Errorf("scanSaved [query='load live state']: %w", err)
	}
	if stateJSON == nil {
		if saved.Version != cachedVersion {
			return modelLive.Saved{}, fmt.Errorf("live state [version=%d]: %w", saved.Version, errStateMissing)
		}
		saved.State = cachedState
	} else if err := json.Unmarshal(stateJSON, &saved.State); err != nil {
		saved.State = modelLive.State{}
		store.logDecodeFailure(saved.Version, err)
	}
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

	saved, stateJSON, err := scanSaved(transaction.QueryRow(queryContext, `
		SELECT version, state
		FROM live_state
		WHERE id = 1
		FOR UPDATE`))
	if err != nil {
		return modelLive.Saved{}, fmt.Errorf("scanSaved [query='lock live state']: %w", err)
	}
	if err := json.Unmarshal(stateJSON, &saved.State); err != nil {
		saved.State = modelLive.State{}
		store.logDecodeFailure(saved.Version, err)
	}
	updatedState := change(saved.State)
	if err := queryContext.Err(); err != nil {
		return modelLive.Saved{}, fmt.Errorf(
			"queryContext.Err [timeout=%s]: %w",
			databaseOperationTimeout,
			err,
		)
	}
	updatedVersion := saved.Version + 1
	encodedState, err := json.Marshal(updatedState)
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
func scanSaved(row rowScanner) (modelLive.Saved, []byte, error) {
	var saved modelLive.Saved
	var stateJSON []byte
	if err := row.Scan(&saved.Version, &stateJSON); err != nil {
		return modelLive.Saved{}, nil, fmt.Errorf("row.Scan: %w", err)
	}
	return saved, stateJSON, nil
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
