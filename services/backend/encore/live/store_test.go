//go:build realredis

package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"log"
	"net"
	"net/url"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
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

func init() {
	isRealRedisSuite = true
}

func TestEmptyStoreLoadsVersionZero(t *testing.T) {
	resetStore(t)
	saved, err := (&store{}).Load(t.Context())
	if err != nil {
		t.Fatalf("load empty store: %v", err)
	}
	if saved.Version != 0 || !reflect.DeepEqual(saved.State, modelLive.State{}) {
		t.Fatalf("empty store saved = %+v, want version 0 and empty state", saved)
	}
}

func TestLoadAndUpdateRecoverFromInvalidStateJSON(t *testing.T) {
	resetStore(t)
	const invalidVersion int64 = 7
	if err := database.String.Set(t.Context(), liveStateVersionKey, invalidVersion); err != nil {
		t.Fatalf("save invalid live state version: %v", err)
	}
	if err := database.String.Set(t.Context(), liveStateKey, `"invalid"`); err != nil {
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

func TestTwoConcurrentUpdatesRetryAndApplyBoth(t *testing.T) {
	resetStore(t)
	initialSaved, err := (&store{}).Update(t.Context(), func(state modelLive.State) modelLive.State {
		return state
	})
	if err != nil {
		t.Fatalf("save initial state: %v", err)
	}

	updatedAt := time.Unix(1000, 0).UTC()
	firstReadReady := make(chan struct{})
	secondSaved := make(chan struct{})
	var firstAttempts atomic.Int32
	firstDone := make(chan error, 1)

	go func() {
		_, err := (&store{}).Update(t.Context(), func(state modelLive.State) modelLive.State {
			if firstAttempts.Add(1) == 1 {
				close(firstReadReady)
				<-secondSaved
			}
			return appendCarParkEntry(state, updatedAt, 5, 10)
		})
		firstDone <- err
	}()

	<-firstReadReady
	if _, err := (&store{}).Update(t.Context(), func(state modelLive.State) modelLive.State {
		return appendCarParkEntry(state, updatedAt, 6, 20)
	}); err != nil {
		close(secondSaved)
		t.Fatalf("second concurrent update: %v", err)
	}
	close(secondSaved)

	if err := <-firstDone; err != nil {
		t.Fatalf("first concurrent update after retry: %v", err)
	}
	if got := firstAttempts.Load(); got != 2 {
		t.Fatalf("first update attempts = %d, want 2", got)
	}

	saved, err := (&store{}).Load(t.Context())
	if err != nil {
		t.Fatalf("load merged state: %v", err)
	}
	assertMergedConcurrentCarParks(t, saved, initialSaved.Version+2)
}

func appendCarParkEntry(state modelLive.State, updatedAt time.Time, carParkID carpark.ID, freeSpots int) modelLive.State {
	report := state.LastCarPark.OrElse(carpark.Report{UpdatedAt: updatedAt})
	report.CarParks = append(report.CarParks, carpark.CarPark{ID: carParkID, FreeSpots: mo.Some(freeSpots)})
	state.LastCarPark = mo.Some(report)
	return state
}

func assertMergedConcurrentCarParks(t *testing.T, saved modelLive.Saved, wantVersion int64) {
	t.Helper()
	if saved.Version != wantVersion {
		t.Fatalf("saved version = %d, want %d", saved.Version, wantVersion)
	}
	report, hasReport := saved.State.LastCarPark.Get()
	if !hasReport || len(report.CarParks) != 2 {
		t.Fatalf("saved car parks = %+v, want two entries from both updates", saved.State.LastCarPark)
	}
	hasFirstCarPark := false
	hasSecondCarPark := false
	for _, entry := range report.CarParks {
		if entry.ID == 5 && entry.FreeSpots.OrElse(0) == 10 {
			hasFirstCarPark = true
		}
		if entry.ID == 6 && entry.FreeSpots.OrElse(0) == 20 {
			hasSecondCarPark = true
		}
	}
	if !hasFirstCarPark || !hasSecondCarPark {
		t.Fatalf("saved car parks = %+v, want IDs 5 and 6", report.CarParks)
	}
}

func TestUpdateFailsAfterFiveConflictingTries(t *testing.T) {
	resetStore(t)
	var attempts int
	_, err := (&store{}).Update(t.Context(), func(state modelLive.State) modelLive.State {
		attempts++
		if _, conflictErr := (&store{}).Update(t.Context(), func(other modelLive.State) modelLive.State {
			return other
		}); conflictErr != nil {
			t.Errorf("conflicting update %d: %v", attempts, conflictErr)
		}
		return state
	})
	if !errors.Is(err, errConcurrentUpdate) {
		t.Fatalf("conflicting update error = %v, want %v", err, errConcurrentUpdate)
	}
	if attempts != maxUpdateAttempts {
		t.Fatalf("attempts = %d, want %d", attempts, maxUpdateAttempts)
	}
}

func TestParallelUpdatesKeepEveryChange(t *testing.T) {
	resetStore(t)
	initialSaved, err := (&store{}).Update(t.Context(), func(state modelLive.State) modelLive.State {
		return state
	})
	if err != nil {
		t.Fatalf("save initial state: %v", err)
	}

	const updateCount = maxUpdateAttempts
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
	wantVersion := initialSaved.Version + updateCount
	if saved.Version != wantVersion {
		t.Errorf("saved version = %d, want %d", saved.Version, wantVersion)
	}
	wantUpdatedAt := time.Time{}.Add(updateCount * time.Second)
	lastReport, hasLastReport := saved.State.LastCarPark.Get()
	if !hasLastReport || !lastReport.UpdatedAt.Equal(wantUpdatedAt) {
		t.Errorf("last update time = %s, want %s", lastReport.UpdatedAt, wantUpdatedAt)
	}
}

func TestPanicInChangeLeavesStoreUsable(t *testing.T) {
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

func TestCancelledUpdateDoesNotSave(t *testing.T) {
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

func TestLoadSeesAnotherInstanceSaveByVersion(t *testing.T) {
	resetStore(t)
	reader := &store{}
	if _, err := reader.Load(t.Context()); err != nil {
		t.Fatalf("prime reader cache: %v", err)
	}
	firstState := modelLive.State{LastCarPark: mo.Some(carpark.Report{UpdatedAt: time.Unix(12345, 0).UTC(), IsStale: true})}
	firstSaved, err := (&store{}).Update(t.Context(), func(modelLive.State) modelLive.State {
		return firstState
	})
	if err != nil {
		t.Fatalf("save first state from another instance: %v", err)
	}

	saved, err := reader.Load(t.Context())
	if err != nil {
		t.Fatalf("load first state from another instance: %v", err)
	}
	if saved.Version != firstSaved.Version || !reflect.DeepEqual(saved.State, firstState) {
		t.Fatalf("loaded saved state = %+v, want version %d and state %+v", saved, firstSaved.Version, firstState)
	}

	if err := database.String.Set(t.Context(), liveStateKey, `"unread when version matches cache"`); err != nil {
		t.Fatalf("overwrite state without changing version: %v", err)
	}
	cached, err := reader.Load(t.Context())
	if err != nil {
		t.Fatalf("load cached version without reading state: %v", err)
	}
	if cached.Version != firstSaved.Version || !reflect.DeepEqual(cached.State, firstState) {
		t.Fatalf("cached saved state = %+v, want cached version %d and state %+v", cached, firstSaved.Version, firstState)
	}

	secondState := modelLive.State{LastCarPark: mo.Some(carpark.Report{UpdatedAt: time.Unix(23456, 0).UTC(), IsStale: false})}
	secondSaved, err := (&store{}).Update(t.Context(), func(modelLive.State) modelLive.State {
		return secondState
	})
	if err != nil {
		t.Fatalf("save second state from another instance: %v", err)
	}
	if secondSaved.Version != firstSaved.Version+1 {
		t.Fatalf("second saved version = %d, want %d", secondSaved.Version, firstSaved.Version+1)
	}
	reloaded, err := reader.Load(t.Context())
	if err != nil {
		t.Fatalf("load second state by version: %v", err)
	}
	if reloaded.Version != secondSaved.Version || !reflect.DeepEqual(reloaded.State, secondState) {
		t.Fatalf("reloaded saved state = %+v, want version %d and state %+v", reloaded, secondSaved.Version, secondState)
	}
}

func TestLoadSeesStateAfterRedisKeysAreDeleted(t *testing.T) {
	resetStore(t)
	const initialVersion int64 = 1
	// Seed a pre-timestamp version so the reset assertion does not depend on a millisecond boundary.
	if err := database.String.Set(t.Context(), liveStateVersionKey, initialVersion); err != nil {
		t.Fatalf("save initial live state version: %v", err)
	}
	if err := database.String.Set(t.Context(), liveStateKey, `{"state":{}}`); err != nil {
		t.Fatalf("save initial live state: %v", err)
	}
	writer := &store{}
	firstState := modelLive.State{LastCarPark: mo.Some(carpark.Report{UpdatedAt: time.Unix(12345, 0).UTC(), IsStale: true})}
	firstSaved, err := writer.Update(t.Context(), func(modelLive.State) modelLive.State {
		return firstState
	})
	if err != nil {
		t.Fatalf("save first state: %v", err)
	}
	secondState := modelLive.State{LastCarPark: mo.Some(carpark.Report{UpdatedAt: time.Unix(23456, 0).UTC(), IsStale: false})}
	secondSaved, err := writer.Update(t.Context(), func(modelLive.State) modelLive.State {
		return secondState
	})
	if err != nil {
		t.Fatalf("save second state: %v", err)
	}

	viewer := &store{}
	previous, err := viewer.Load(t.Context())
	if err != nil {
		t.Fatalf("load second state as viewer: %v", err)
	}
	if previous.Version != secondSaved.Version || !reflect.DeepEqual(previous.State, secondState) {
		t.Fatalf("viewer state before Redis loss = %+v, want version %d and state %+v", previous, secondSaved.Version, secondState)
	}
	if secondSaved.Version <= firstSaved.Version {
		t.Fatalf("second version = %d, want greater than first version %d", secondSaved.Version, firstSaved.Version)
	}

	if _, err := database.Generic.Del(t.Context(), liveStateVersionKey, liveStateKey); err != nil {
		t.Fatalf("delete Redis live state keys: %v", err)
	}
	thirdState := modelLive.State{LastCarPark: mo.Some(carpark.Report{UpdatedAt: time.Unix(34567, 0).UTC(), IsStale: true})}
	thirdSaved, err := writer.Update(t.Context(), func(modelLive.State) modelLive.State {
		return thirdState
	})
	if err != nil {
		t.Fatalf("save state after Redis loss: %v", err)
	}

	loaded, err := viewer.Load(t.Context())
	if err != nil {
		t.Fatalf("load state after Redis loss: %v", err)
	}
	if loaded.Version <= previous.Version || loaded.Version != thirdSaved.Version || !reflect.DeepEqual(loaded.State, thirdState) {
		t.Fatalf("viewer state after Redis loss = %+v, want version above %d and state %+v", loaded, previous.Version, thirdState)
	}
}

func TestSavedVersionsPublishesReconnectsAndCloses(t *testing.T) {
	resetStore(t)
	subscriptionContext, cancelSubscription := context.WithCancel(t.Context())
	defer cancelSubscription()

	versions := (&store{}).SavedVersions(subscriptionContext)
	firstSaved, err := (&store{}).Update(t.Context(), func(state modelLive.State) modelLive.State {
		return state
	})
	if err != nil {
		t.Fatalf("first update: %v", err)
	}
	if got := readSavedVersion(t, versions); got != firstSaved.Version {
		t.Fatalf("first published version = %d, want %d", got, firstSaved.Version)
	}

	killRedisPubsubClients(t)
	deadline := time.Now().Add(5 * time.Second)
	var receivedAfterReconnect bool
	for time.Now().Before(deadline) {
		saved, err := (&store{}).Update(t.Context(), func(state modelLive.State) modelLive.State {
			return state
		})
		if err != nil {
			t.Fatalf("update after pubsub drop: %v", err)
		}
		select {
		case got, isOpen := <-versions:
			if !isOpen {
				t.Fatal("versions channel closed before context cancellation")
			}
			if got == saved.Version {
				receivedAfterReconnect = true
			}
		case <-time.After(250 * time.Millisecond):
		}
		if receivedAfterReconnect {
			break
		}
	}
	if !receivedAfterReconnect {
		t.Fatal("subscription did not reconnect after pubsub connection error")
	}

	cancelSubscription()
	select {
	case _, isOpen := <-versions:
		if isOpen {
			for range versions {
			}
		}
	case <-time.After(5 * time.Second):
		t.Fatal("versions channel did not close on context cancellation")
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
	if _, err := database.Generic.Del(t.Context(), liveStateVersionKey, liveStateKey); err != nil {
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
		t.Fatalf("update state after previous attempt: %v", err)
	}
}

func readSavedVersion(t *testing.T, versions <-chan int64) int64 {
	t.Helper()
	select {
	case version, isOpen := <-versions:
		if !isOpen {
			t.Fatal("versions channel closed unexpectedly")
		}
		return version
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for saved version notification")
		return 0
	}
}

func killRedisPubsubClients(t *testing.T) {
	t.Helper()
	connectionString, err := database.ConnectionString()
	if err != nil {
		t.Fatalf("redis connection string: %v", err)
	}
	parsedURL, err := url.Parse(connectionString)
	if err != nil {
		t.Fatalf("parse redis connection string %q: %v", connectionString, err)
	}
	connection, err := net.DialTimeout("tcp", parsedURL.Host, 2*time.Second)
	if err != nil {
		t.Fatalf("dial redis %s: %v", parsedURL.Host, err)
	}
	defer func() { _ = connection.Close() }()
	_ = connection.SetDeadline(time.Now().Add(2 * time.Second))
	if _, err := connection.Write([]byte("*4\r\n$6\r\nCLIENT\r\n$4\r\nKILL\r\n$4\r\nTYPE\r\n$6\r\npubsub\r\n")); err != nil {
		t.Fatalf("send CLIENT KILL: %v", err)
	}
	reply, err := bufio.NewReader(connection).ReadString('\n')
	if err != nil || !strings.HasPrefix(reply, ":") {
		t.Fatalf("CLIENT KILL reply = %q, err = %v", reply, err)
	}
}
