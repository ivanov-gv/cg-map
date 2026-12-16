// Package main runs the Encore service and stores its shared live state in PostgreSQL.
package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"sync"
	"time"

	backendLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"sdk.encore.dev/v2/storage/postgres"
)

const databaseOperationTimeout = 5 * time.Second

var database = postgres.NewDatabase("live", postgres.DatabaseConfig{Migrations: "./migrations"})

var _ backendLive.Store = (*store)(nil)

// store caches one state version while PostgreSQL coordinates all instances.
type store struct {
	mutex             sync.Mutex
	version           int64
	state             backendLive.State
	invalidVersion    int64
	hasInvalidVersion bool
}

// Load returns shared state, reading JSON only when the database version changes.
func (store *store) Load(ctx context.Context) (backendLive.Saved, error) {
	queryContext, cancel := context.WithTimeout(ctx, databaseOperationTimeout)
	defer cancel()

	cachedVersion, cachedState := store.cached()
	saved, stateJSON, err := scanSaved(database.QueryRow(queryContext, `
		SELECT version, CASE WHEN version <> $1 THEN state END,
			last_home_report_at, last_own_check_at
		FROM live_state
		WHERE id = 1`, cachedVersion))
	if err != nil {
		return backendLive.Saved{}, fmt.Errorf("load live state: %w", err)
	}
	if stateJSON == nil {
		if saved.Version != cachedVersion {
			return backendLive.Saved{}, fmt.Errorf("load live state version %d without its state", saved.Version)
		}
		saved.State = cachedState
	} else if err := json.Unmarshal(stateJSON, &saved.State); err != nil {
		saved.State = backendLive.State{}
		store.logDecodeFailure(saved.Version, err)
	}
	store.remember(saved.Version, saved.State)
	return saved, nil
}

// Update applies change under a row lock and increments the version only when it saves.
func (store *store) Update(ctx context.Context, change func(backendLive.Saved) (backendLive.Saved, bool)) (backendLive.Saved, error) {
	queryContext, cancel := context.WithTimeout(ctx, databaseOperationTimeout)
	defer cancel()

	transaction, err := database.Begin(queryContext)
	if err != nil {
		return backendLive.Saved{}, fmt.Errorf("begin live state update: %w", err)
	}
	defer func() { _ = transaction.Rollback() }()

	saved, stateJSON, err := scanSaved(transaction.QueryRow(queryContext, `
		SELECT version, state, last_home_report_at, last_own_check_at
		FROM live_state
		WHERE id = 1
		FOR UPDATE`))
	if err != nil {
		return backendLive.Saved{}, fmt.Errorf("lock live state: %w", err)
	}
	if err := json.Unmarshal(stateJSON, &saved.State); err != nil {
		saved.State = backendLive.State{}
		store.logDecodeFailure(saved.Version, err)
	}
	updated, shouldSave := change(saved)
	if err := queryContext.Err(); err != nil {
		return backendLive.Saved{}, fmt.Errorf("cancel live state update: %w", err)
	}
	if !shouldSave {
		store.remember(saved.Version, saved.State)
		return saved, nil
	}
	updated.Version = saved.Version + 1
	encodedState, err := json.Marshal(updated.State)
	if err != nil {
		return backendLive.Saved{}, fmt.Errorf("encode live state: %w", err)
	}
	_, err = transaction.Exec(queryContext, `
		UPDATE live_state
		SET version = $1, state = $2, last_home_report_at = $3, last_own_check_at = $4
		WHERE id = 1`, updated.Version, encodedState, nullableTime(updated.LastHomeReportAt), nullableTime(updated.LastOwnCheckAt))
	if err != nil {
		return backendLive.Saved{}, fmt.Errorf("write live state: %w", err)
	}
	if err := transaction.Commit(); err != nil {
		return backendLive.Saved{}, fmt.Errorf("commit live state update: %w", err)
	}
	store.remember(updated.Version, updated.State)
	return updated, nil
}

// rowScanner is the shared Scan method of Encore query rows and transactions.
type rowScanner interface {
	Scan(dest ...any) error
}

// scanSaved reads the version, optional JSON state, and coordination timestamps.
func scanSaved(row rowScanner) (backendLive.Saved, []byte, error) {
	var saved backendLive.Saved
	var stateJSON []byte
	var lastHomeReportAt sql.NullTime
	var lastOwnCheckAt sql.NullTime
	if err := row.Scan(&saved.Version, &stateJSON, &lastHomeReportAt, &lastOwnCheckAt); err != nil {
		return backendLive.Saved{}, nil, err
	}
	if lastHomeReportAt.Valid {
		saved.LastHomeReportAt = lastHomeReportAt.Time
	}
	if lastOwnCheckAt.Valid {
		saved.LastOwnCheckAt = lastOwnCheckAt.Time
	}
	return saved, stateJSON, nil
}

// cached returns the last state observed by this instance.
func (store *store) cached() (int64, backendLive.State) {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	return store.version, store.state
}

// remember advances the local cache without replacing a newer version.
func (store *store) remember(version int64, state backendLive.State) {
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
	if store.hasInvalidVersion && store.invalidVersion == version {
		return false
	}
	store.invalidVersion = version
	store.hasInvalidVersion = true
	return true
}

// nullableTime stores a zero Go time as SQL NULL.
func nullableTime(value time.Time) any {
	if value.IsZero() {
		return nil
	}
	return value
}
