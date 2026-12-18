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

	generatedRoutes "github.com/ivanov-gv/cg-map/services/backend/gen/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	routeService "github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/samber/mo"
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
	if _, err := database.Exec(t.Context(), `
		UPDATE live_state
		SET version = $1, state = $2::jsonb
		WHERE id = 1`, invalidVersion, `"invalid"`); err != nil {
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
	if loaded.Version != invalidVersion || !reflect.DeepEqual(loaded.State, modelLive.State{}) {
		t.Fatalf("loaded saved state = %+v, want empty state with version %d", loaded, invalidVersion)
	}

	updatedAt := time.Unix(67890, 0).UTC()
	replacementState := modelLive.State{LastCarPark: mo.Some(carpark.Report{UpdatedAt: updatedAt, IsStale: true})}
	updated, err := instance.Update(t.Context(), func(state modelLive.State) modelLive.State {
		if !reflect.DeepEqual(state, modelLive.State{}) {
			t.Errorf("state passed to update = %+v, want empty state", state)
		}
		return replacementState
	})
	if err != nil {
		t.Fatalf("replace invalid state: %v", err)
	}
	if updated.Version != invalidVersion+1 || !reflect.DeepEqual(updated.State, replacementState) {
		t.Fatalf("updated saved state = %+v, want replacement state and incremented version", updated)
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
			_, err := instance.Update(t.Context(), func(state modelLive.State) modelLive.State {
				lastReport, hasLastReport := state.LastCarPark.Get()
				if !hasLastReport {
					lastReport = carpark.Report{}
				}
				state.LastCarPark = mo.Some(carpark.Report{UpdatedAt: lastReport.UpdatedAt.Add(time.Second), IsStale: true})
				return state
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
	wantUpdatedAt := time.Time{}.Add(updateCount * time.Second)
	lastReport, hasLastReport := saved.State.LastCarPark.Get()
	if !hasLastReport || !lastReport.UpdatedAt.Equal(wantUpdatedAt) {
		t.Errorf("last update time = %s, want %s", lastReport.UpdatedAt, wantUpdatedAt)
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
		_, _ = (&store{}).Update(t.Context(), func(modelLive.State) modelLive.State {
			panic("change failed")
		})
	}()
	assertStoreCanUpdate(t)
}

func TestCancelledUpdateReleasesRowLock(t *testing.T) {
	resetStore(t)
	ctx, cancel := context.WithCancel(t.Context())
	_, err := (&store{}).Update(ctx, func(state modelLive.State) modelLive.State {
		cancel()
		return state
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
	updatedAt := time.Unix(12345, 0).UTC()
	state := modelLive.State{LastCarPark: mo.Some(carpark.Report{UpdatedAt: updatedAt, IsStale: true})}
	if _, err := (&store{}).Update(t.Context(), func(modelLive.State) modelLive.State {
		return state
	}); err != nil {
		t.Fatalf("save from another instance: %v", err)
	}

	saved, err := reader.Load(t.Context())
	if err != nil {
		t.Fatalf("load another instance save: %v", err)
	}
	if saved.Version != 1 || !reflect.DeepEqual(saved.State, state) {
		t.Fatalf("loaded saved state = %+v, want version 1 and state %+v", saved, state)
	}
}

func TestMovementStateRoundTripsAfterTwoBusReports(t *testing.T) {
	resetStore(t)
	liveService := serviceLive.NewService(routeService.NewNetwork(generatedRoutes.Variants), carparks.NewService())
	firstCheckedAt := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	state, err := liveService.ApplyReport(modelLive.State{}, modelLive.Report{
		Vehicles: mo.Some(modelLive.VehicleReport{
			CheckedAt: firstCheckedAt,
			Rows:      []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
		}),
	}, firstCheckedAt)
	if err != nil {
		t.Fatalf("apply first vehicle report: %v", err)
	}
	secondCheckedAt := firstCheckedAt.Add(13 * time.Second)
	state, err = liveService.ApplyReport(state, modelLive.Report{
		Vehicles: mo.Some(modelLive.VehicleReport{
			CheckedAt: secondCheckedAt,
			Rows:      []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.2603, Latitude: 42.44}},
		}),
	}, secondCheckedAt)
	if err != nil {
		t.Fatalf("apply second vehicle report: %v", err)
	}

	if _, err := (&store{}).Update(t.Context(), func(modelLive.State) modelLive.State {
		return state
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

func TestStoreSavesBusAndCountWithNULCarParkName(t *testing.T) {
	resetStore(t)
	updatedAt := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	liveService := serviceLive.NewService(routeService.NewNetwork(generatedRoutes.Variants), carparks.NewService())
	state, err := liveService.ApplyReport(modelLive.State{}, modelLive.Report{
		Vehicles: mo.Some(modelLive.VehicleReport{
			CheckedAt: updatedAt,
			Rows:      []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
		}),
		CarParks: mo.Some(carpark.Report{
			UpdatedAt: updatedAt,
			CarParks:  []carpark.CarPark{{ID: 5, FreeSpots: mo.Some(308), Name: mo.Some("G4\x00")}},
		}),
	}, updatedAt)
	if err != nil {
		t.Fatalf("apply live report: %v", err)
	}
	if _, err := (&store{}).Update(t.Context(), func(modelLive.State) modelLive.State {
		return state
	}); err != nil {
		t.Fatalf("save live state: %v", err)
	}

	saved, err := (&store{}).Load(t.Context())
	if err != nil {
		t.Fatalf("load live state: %v", err)
	}
	hasBus := false
	for _, vehicle := range saved.State.LastMovement.Vehicles {
		if vehicle.Line == "6A" {
			hasBus = true
		}
	}
	if !hasBus {
		t.Fatalf("saved vehicles = %+v, want bus 6A", saved.State.LastMovement.Vehicles)
	}

	carParkReport, hasCarParkReport := saved.State.LastCarPark.Get()
	if !hasCarParkReport {
		t.Fatal("saved state has no car park report")
	}
	hasCountWithoutName := false
	for _, carPark := range carParkReport.CarParks {
		if carPark.ID == 5 && carPark.FreeSpots.OrElse(0) == 308 && !carPark.Name.IsPresent() {
			hasCountWithoutName = true
		}
	}
	if !hasCountWithoutName {
		t.Fatalf("saved car parks = %+v, want count 308 without name", carParkReport.CarParks)
	}
}

func resetStore(t *testing.T) {
	t.Helper()
	_, err := database.Exec(t.Context(), `
		UPDATE live_state
		SET version = 0, state = '{}'::jsonb
		WHERE id = 1`)
	if err != nil {
		t.Fatalf("reset live state: %v", err)
	}
}

func assertStoreCanUpdate(t *testing.T) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if _, err := (&store{}).Update(ctx, func(state modelLive.State) modelLive.State {
		return state
	}); err != nil {
		t.Fatalf("update row after previous transaction: %v", err)
	}
}
