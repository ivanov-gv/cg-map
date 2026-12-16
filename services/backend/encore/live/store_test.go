package main

import (
	"bytes"
	"context"
	"errors"
	"log"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	backendLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
)

func TestMigrationCreatesOneRow(t *testing.T) {
	var rowCount int
	if err := database.QueryRow(t.Context(), `SELECT count(*) FROM live_state`).Scan(&rowCount); err != nil {
		t.Fatalf("count live state rows: %v", err)
	}
	if rowCount != 1 {
		t.Fatalf("live state row count = %d, want 1", rowCount)
	}
}

func TestLoadAndUpdateRecoverFromInvalidStateJSON(t *testing.T) {
	resetStore(t)
	const invalidVersion int64 = 7
	lastHomeReportAt := time.Unix(12345, 0).UTC()
	lastOwnCheckAt := time.Unix(67890, 0).UTC()
	if _, err := database.Exec(t.Context(), `
		UPDATE live_state
		SET version = $1, state = $2::jsonb, last_home_report_at = $3, last_own_check_at = $4
		WHERE id = 1`, invalidVersion, `"invalid"`, lastHomeReportAt, lastOwnCheckAt); err != nil {
		t.Fatalf("save invalid live state: %v", err)
	}

	var logOutput bytes.Buffer
	originalLogOutput := log.Writer()
	log.SetOutput(&logOutput)
	t.Cleanup(func() { log.SetOutput(originalLogOutput) })

	instance := &store{}
	loaded, err := instance.Load(t.Context())
	if err != nil {
		t.Fatalf("load invalid state: %v", err)
	}
	if loaded.Version != invalidVersion || !loaded.LastHomeReportAt.Equal(lastHomeReportAt) || !loaded.LastOwnCheckAt.Equal(lastOwnCheckAt) || !reflect.DeepEqual(loaded.State, backendLive.State{}) {
		t.Fatalf("loaded saved state = %+v, want empty state with version %d and saved times", loaded, invalidVersion)
	}

	replacementState := backendLive.State{LastCarPark: carparks.Report{UpdatedAt: lastOwnCheckAt, IsStale: true}}
	updated, err := instance.Update(t.Context(), func(saved backendLive.Saved) (backendLive.Saved, bool) {
		if saved.Version != invalidVersion || !saved.LastHomeReportAt.Equal(lastHomeReportAt) || !saved.LastOwnCheckAt.Equal(lastOwnCheckAt) || !reflect.DeepEqual(saved.State, backendLive.State{}) {
			t.Errorf("state passed to update = %+v, want empty state with version %d and saved times", saved, invalidVersion)
		}
		saved.State = replacementState
		return saved, true
	})
	if err != nil {
		t.Fatalf("replace invalid state: %v", err)
	}
	if updated.Version != invalidVersion+1 || !updated.LastHomeReportAt.Equal(lastHomeReportAt) || !updated.LastOwnCheckAt.Equal(lastOwnCheckAt) || !reflect.DeepEqual(updated.State, replacementState) {
		t.Fatalf("updated saved state = %+v, want replacement state, incremented version, and saved times", updated)
	}
	if count := bytes.Count(logOutput.Bytes(), []byte("using empty state")); count != 1 {
		t.Errorf("invalid state log count = %d, want one for version %d", count, invalidVersion)
	}
}

func TestParallelUpdatesKeepEveryChange(t *testing.T) {
	resetStore(t)

	const updateCount = 20
	var updates sync.WaitGroup
	updateErrors := make(chan error, updateCount)
	for range updateCount {
		updates.Add(1)
		go func() {
			defer updates.Done()
			instance := &store{}
			_, err := instance.Update(t.Context(), func(saved backendLive.Saved) (backendLive.Saved, bool) {
				saved.LastOwnCheckAt = time.Unix(saved.Version+1, 0)
				return saved, true
			})
			updateErrors <- err
		}()
	}
	updates.Wait()
	close(updateErrors)
	for err := range updateErrors {
		if err != nil {
			t.Errorf("parallel update: %v", err)
		}
	}

	saved, err := (&store{}).Load(t.Context())
	if err != nil {
		t.Fatalf("load parallel updates: %v", err)
	}
	if saved.Version != updateCount {
		t.Errorf("saved version = %d, want %d", saved.Version, updateCount)
	}
	if want := time.Unix(updateCount, 0); !saved.LastOwnCheckAt.Equal(want) {
		t.Errorf("last own check = %s, want %s", saved.LastOwnCheckAt, want)
	}
}

func TestFalseUpdateDoesNotWrite(t *testing.T) {
	resetStore(t)
	beforeVersion, beforeTransactionID := readVersionAndTransactionID(t)
	instance := &store{}
	saved, err := instance.Update(t.Context(), func(saved backendLive.Saved) (backendLive.Saved, bool) {
		saved.LastOwnCheckAt = time.Unix(5, 0)
		return saved, false
	})
	if err != nil {
		t.Fatalf("skip update: %v", err)
	}
	if saved.Version != 0 || !saved.LastOwnCheckAt.IsZero() {
		t.Errorf("saved after skipped update = %+v, want the unchanged row", saved)
	}
	afterVersion, afterTransactionID := readVersionAndTransactionID(t)
	if afterVersion != beforeVersion || afterTransactionID != beforeTransactionID {
		t.Errorf("row after skipped update = (version %d, xmin %s), want unchanged (version %d, xmin %s)", afterVersion, afterTransactionID, beforeVersion, beforeTransactionID)
	}
}

func TestPanicInChangeReleasesRowLock(t *testing.T) {
	resetStore(t)
	func() {
		defer func() {
			if recovered := recover(); recovered == nil {
				t.Fatal("update did not propagate the change panic")
			}
		}()
		_, _ = (&store{}).Update(t.Context(), func(backendLive.Saved) (backendLive.Saved, bool) {
			panic("change failed")
		})
	}()
	assertStoreCanUpdate(t)
}

func TestCancelledUpdateReleasesRowLock(t *testing.T) {
	resetStore(t)
	ctx, cancel := context.WithCancel(t.Context())
	_, err := (&store{}).Update(ctx, func(saved backendLive.Saved) (backendLive.Saved, bool) {
		cancel()
		return saved, false
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled update error = %v, want context.Canceled", err)
	}
	assertStoreCanUpdate(t)
}

func TestLoadSeesAnotherInstanceSave(t *testing.T) {
	resetStore(t)
	reader := &store{}
	if _, err := reader.Load(t.Context()); err != nil {
		t.Fatalf("prime reader cache: %v", err)
	}
	lastHomeReportAt := time.Unix(12345, 0).UTC()
	state := backendLive.State{LastCarPark: carparks.Report{UpdatedAt: lastHomeReportAt, IsStale: true}}
	if _, err := (&store{}).Update(t.Context(), func(saved backendLive.Saved) (backendLive.Saved, bool) {
		saved.LastHomeReportAt = lastHomeReportAt
		saved.State = state
		return saved, true
	}); err != nil {
		t.Fatalf("save from another instance: %v", err)
	}

	saved, err := reader.Load(t.Context())
	if err != nil {
		t.Fatalf("load another instance save: %v", err)
	}
	if saved.Version != 1 || !saved.LastHomeReportAt.Equal(lastHomeReportAt) || !reflect.DeepEqual(saved.State, state) {
		t.Fatalf("loaded saved state = %+v, want version 1, report time %s, and state %+v", saved, lastHomeReportAt, state)
	}
}

func TestMovementStateRoundTripsAfterTwoBusReports(t *testing.T) {
	resetStore(t)
	network, err := routes.Load()
	if err != nil {
		t.Fatalf("load route network: %v", err)
	}
	firstCheckedAt := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	state := backendLive.Apply(backendLive.State{}, network, backendLive.Report{
		Vehicles: &backendLive.VehicleReport{
			CheckedAt: firstCheckedAt,
			Rows:      []vehicles.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
		},
	}, firstCheckedAt)
	secondCheckedAt := firstCheckedAt.Add(13 * time.Second)
	state = backendLive.Apply(state, network, backendLive.Report{
		Vehicles: &backendLive.VehicleReport{
			CheckedAt: secondCheckedAt,
			Rows:      []vehicles.UpstreamVehicle{{Route: "6A", Longitude: 19.2603, Latitude: 42.44}},
		},
	}, secondCheckedAt)

	if _, err := (&store{}).Update(t.Context(), func(saved backendLive.Saved) (backendLive.Saved, bool) {
		saved.State = state
		return saved, true
	}); err != nil {
		t.Fatalf("save movement state: %v", err)
	}
	loaded, err := (&store{}).Load(t.Context())
	if err != nil {
		t.Fatalf("load movement state: %v", err)
	}
	if !reflect.DeepEqual(loaded.State, state) {
		t.Fatalf("loaded movement state = %+v, want %+v", loaded.State, state)
	}
}

func TestOwnCheckReportSurvivesPostgresTimestampPrecision(t *testing.T) {
	resetStore(t)
	network, err := routes.Load()
	if err != nil {
		t.Fatalf("load route network: %v", err)
	}
	checkedAt := time.Now().Truncate(time.Microsecond).Add(time.Nanosecond)
	report := backendLive.Report{
		Vehicles: &backendLive.VehicleReport{
			CheckedAt: checkedAt,
			Rows:      []vehicles.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
		},
	}
	checkerStarted := make(chan struct{}, 1)
	checker := testChecker(func(context.Context) backendLive.Report {
		checkerStarted <- struct{}{}
		return report
	})
	broadcaster := backendLive.NewBroadcaster()
	defer broadcaster.Close()
	host := backendLive.NewHost(&store{}, checker, network, broadcaster, func() time.Time { return checkedAt })
	ctx, cancel := context.WithCancel(t.Context())
	finished := make(chan struct{})
	go func() {
		host.Run(ctx)
		close(finished)
	}()
	defer func() {
		cancel()
		<-finished
	}()
	select {
	case <-checkerStarted:
	case <-time.After(time.Second):
		t.Fatal("own check did not start")
	}

	reader := &store{}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		saved, err := reader.Load(t.Context())
		if err != nil {
			t.Fatalf("load own check report: %v", err)
		}
		if saved.Version >= 2 {
			message := saved.State.Message(checkedAt)
			if message.Vehicles == nil || len(message.Vehicles.Items) != 1 {
				t.Fatalf("saved state after own check = %+v, want the fetched vehicle report", saved.State)
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("second store did not load the host's own check report")
}

// testChecker adapts a function to the host check interface.
type testChecker func(context.Context) backendLive.Report

// Check returns the report provided by the test.
func (checker testChecker) Check(ctx context.Context) backendLive.Report {
	return checker(ctx)
}

func resetStore(t *testing.T) {
	t.Helper()
	_, err := database.Exec(t.Context(), `
		UPDATE live_state
		SET version = 0, state = '{}'::jsonb, last_home_report_at = NULL, last_own_check_at = NULL
		WHERE id = 1`)
	if err != nil {
		t.Fatalf("reset live state: %v", err)
	}
}

func readVersionAndTransactionID(t *testing.T) (int64, string) {
	t.Helper()
	var version int64
	var transactionID string
	if err := database.QueryRow(t.Context(), `SELECT version, xmin::text FROM live_state WHERE id = 1`).Scan(&version, &transactionID); err != nil {
		t.Fatalf("read live state version: %v", err)
	}
	return version, transactionID
}

func assertStoreCanUpdate(t *testing.T) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if _, err := (&store{}).Update(ctx, func(saved backendLive.Saved) (backendLive.Saved, bool) {
		return saved, true
	}); err != nil {
		t.Fatalf("update row after previous transaction: %v", err)
	}
}
