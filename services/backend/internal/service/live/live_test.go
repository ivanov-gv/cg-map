package live

import (
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	generatedRoutes "github.com/ivanov-gv/cg-map/services/backend/gen/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
	"github.com/samber/lo"
	"github.com/samber/mo"
)

func TestPartsExpireIndependently(t *testing.T) {
	service := newTestService(t)
	baseTime := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)

	state := modelLive.State{}
	var err error
	state, err = service.ApplyReport(state, busReport(baseTime, modelLive.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44}), baseTime)
	if err != nil {
		t.Fatalf("apply vehicles: %v", err)
	}
	carParkTime := baseTime.Add(30 * time.Second)
	state, err = service.ApplyReport(state, carParkReport(carParkTime, false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}), carParkTime)
	if err != nil {
		t.Fatalf("apply car parks: %v", err)
	}

	snapshot := service.Snapshot(state, baseTime)
	if !snapshot.Vehicles.IsPresent() || !snapshot.CarParks.IsPresent() {
		t.Fatal("both parts should be present")
	}

	// Advance past vehicle expiry only (61s after vehicle check)
	now := baseTime.Add(61 * time.Second)
	snapshot = service.Snapshot(state, now)
	if snapshot.Vehicles.IsPresent() {
		t.Error("vehicles should be expired")
	}
	if !snapshot.CarParks.IsPresent() {
		t.Error("car parks should still be present")
	}

	// Advance past car park expiry (31s more = 92s after vehicle check, 62s after car park update)
	now = now.Add(31 * time.Second)
	snapshot = service.Snapshot(state, now)
	if snapshot.CarParks.IsPresent() {
		t.Error("car parks should be expired")
	}
}

func TestInitialStateHasNoTrustedPartsAtZeroTime(t *testing.T) {
	service := NewService(routes.NewNetwork(nil), carparks.NewService())
	snapshot := service.Snapshot(modelLive.State{}, time.Time{})
	if snapshot.Vehicles.IsPresent() || snapshot.CarParks.IsPresent() {
		t.Fatalf("zero state should have no trusted parts, got %+v", snapshot)
	}
}

func TestStateJSONRoundTripContinuesIDs(t *testing.T) {
	service := newTestService(t)
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)

	state, err := service.ApplyReport(modelLive.State{}, busReport(now, modelLive.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44}), now)
	if err != nil {
		t.Fatalf("apply vehicles: %v", err)
	}
	state, err = service.ApplyReport(state, carParkReport(now, false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}), now)
	if err != nil {
		t.Fatalf("apply car parks: %v", err)
	}

	previousVehicles, hasVehicles := service.Snapshot(state, now).Vehicles.Get()
	firstVehicleBeforeLoad, hasFirstVehicle := lo.First(previousVehicles.Vehicles)
	if !hasVehicles || len(previousVehicles.Vehicles) != 1 || !hasFirstVehicle {
		t.Fatalf("expected one vehicle before loading, got %+v", previousVehicles)
	}
	lastPositionBeforeLoading, hasLastPosition := lo.Last(firstVehicleBeforeLoad.Positions)
	if !hasLastPosition {
		t.Fatal("expected vehicle position before loading")
	}

	data := mustMarshal(t, state)
	var loaded modelLive.State
	if err := json.Unmarshal(data, &loaded); err != nil {
		t.Fatalf("unmarshal state: %v", err)
	}
	loadedVehicles, hasLoadedVehicles := service.Snapshot(loaded, now).Vehicles.Get()
	if !hasLoadedVehicles || len(loadedVehicles.Vehicles) != 1 {
		t.Fatalf("expected vehicle after loading, got %+v", loadedVehicles)
	}

	now = now.Add(time.Second)
	loaded, err = service.ApplyReport(loaded, busReport(now, modelLive.UpstreamVehicle{Route: "6A", Longitude: 19.2601, Latitude: 42.44}), now)
	if err != nil {
		t.Fatalf("apply vehicles after load: %v", err)
	}

	afterUpdate, hasAfterUpdate := service.Snapshot(loaded, now).Vehicles.Get()
	updatedVehicle, hasUpdatedVehicle := lo.First(afterUpdate.Vehicles)
	if !hasAfterUpdate || len(afterUpdate.Vehicles) != 1 || !hasUpdatedVehicle || updatedVehicle.ID != "1" {
		t.Fatalf("expected same ID after round trip, got %+v", afterUpdate)
	}
	firstPositionAfterLoad, _ := lo.First(updatedVehicle.Positions)
	if !reflect.DeepEqual(firstPositionAfterLoad, lastPositionBeforeLoading) {
		t.Errorf("first position after loading = %+v, want previous last position %+v", firstPositionAfterLoad, lastPositionBeforeLoading)
	}
}

type refusedReportCase struct {
	name        string
	report      modelLive.Report
	arrival     time.Time
	wantErr     error
	wantContext string
}

func refusedReportCases(now time.Time) []refusedReportCase {
	validVehicle := modelLive.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44}
	brokenVehicle := modelLive.UpstreamVehicle{Route: "6A", Longitude: 0, Latitude: 0}
	sampleLot := carpark.CarPark{ID: 5, FreeSpots: mo.Some(100)}
	return []refusedReportCase{
		{"future vehicle report", busReport(now.Add(61*time.Second), validVehicle), now, ErrReportFromFuture, "vehicle report clock [checkedAt="},
		{"old vehicle report", busReport(now.Add(-61*time.Second), validVehicle), now, ErrReportTooOld, "vehicle report age [checkedAt="},
		{"repeated vehicle report", busReport(now, validVehicle), now, ErrReportOutOfOrder, "vehicle report order [checkedAt="},
		{"broken vehicle rows", busReport(now.Add(time.Second), brokenVehicle), now.Add(time.Second), vehicles.ErrNoValidVehicles, "vehicles.Normalize [rows=1]"},
		{"older car park report", carParkReport(now.Add(-10*time.Second), false, sampleLot), now, ErrReportOutOfOrder, "car park report order [updatedAt="},
		{"old car park report", carParkReport(now.Add(-61*time.Second), false, sampleLot), now, ErrReportTooOld, "car park report age [updatedAt="},
		{"future car park report", carParkReport(now.Add(61*time.Second), false, sampleLot), now, ErrReportFromFuture, "car park report clock [updatedAt="},
	}
}

func TestReportsThatMustNotChangeStateReturnReason(t *testing.T) {
	service := newTestService(t)
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)

	state, err := service.ApplyReport(modelLive.State{}, busReport(now, modelLive.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44}), now)
	if err != nil {
		t.Fatalf("initial vehicle report: %v", err)
	}
	state, err = service.ApplyReport(state, carParkReport(now, false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}), now)
	if err != nil {
		t.Fatalf("initial car park report: %v", err)
	}

	for _, testCase := range refusedReportCases(now) {
		t.Run(testCase.name, func(t *testing.T) {
			got, applyErr := service.ApplyReport(state, testCase.report, testCase.arrival)
			if !reflect.DeepEqual(got, state) {
				t.Errorf("state changed: got %#v", got)
			}
			if !errors.Is(applyErr, testCase.wantErr) {
				t.Fatalf("err = %v, want %v", applyErr, testCase.wantErr)
			}
			if !strings.Contains(applyErr.Error(), testCase.wantContext) {
				t.Errorf("err = %q, want context %q", applyErr.Error(), testCase.wantContext)
			}
		})
	}
}

func TestApplyReportKeepsValidPartWhenOtherPartIsRefused(t *testing.T) {
	service := newTestService(t)
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)
	combined := modelLive.Report{
		Vehicles: mo.Some(modelLive.VehicleReport{
			CheckedAt: now,
			Rows:      []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
		}),
		CarParks: mo.Some(carpark.Report{
			UpdatedAt: now.Add(61 * time.Second),
			CarParks:  []carpark.CarPark{{ID: 5, FreeSpots: mo.Some(308)}},
		}),
	}

	state, err := service.ApplyReport(modelLive.State{}, combined, now)
	if !errors.Is(err, ErrReportFromFuture) {
		t.Fatalf("err = %v, want ErrReportFromFuture", err)
	}
	snapshot := service.Snapshot(state, now)
	if !snapshot.Vehicles.IsPresent() || snapshot.CarParks.IsPresent() {
		t.Fatalf("snapshot = %+v, want accepted vehicles and refused car parks", snapshot)
	}
}

func TestStaleCarParkReportKeepsStoredTimestampAndAllowsNewReport(t *testing.T) {
	service := NewService(routes.NewNetwork(nil), carparks.NewService())
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)

	state, err := service.ApplyReport(modelLive.State{}, carParkReport(now, false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}), now)
	if err != nil {
		t.Fatalf("initial car parks: %v", err)
	}
	futureReportAt := time.Date(2099, 1, 1, 0, 0, 0, 0, time.UTC)
	state, err = service.ApplyReport(state, carParkReport(futureReportAt, true, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}), now)
	if err != nil {
		t.Fatalf("stale car parks: %v", err)
	}
	if snapshot := service.Snapshot(state, now); snapshot.CarParks.IsPresent() {
		t.Fatalf("stale report left car parks visible: %+v", snapshot.CarParks)
	}
	storedCarPark, hasStoredCarPark := state.LastCarPark.Get()
	if !hasStoredCarPark || !storedCarPark.IsStale || !storedCarPark.UpdatedAt.Equal(now) {
		t.Fatalf("stale report changed stored timestamp: %+v", state.LastCarPark)
	}

	newerArrival := now.Add(time.Second)
	state, err = service.ApplyReport(state, carParkReport(newerArrival, false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(301)}), newerArrival)
	if err != nil {
		t.Fatalf("restored car parks: %v", err)
	}
	trustedCarParks, isTrusted := service.Snapshot(state, newerArrival).CarParks.Get()
	if !isTrusted || len(trustedCarParks.CarParks) != 1 || trustedCarParks.CarParks[5].FreeSpots != 301 {
		t.Fatalf("newer good report did not restore car parks: %+v", trustedCarParks)
	}
}

func TestFutureVehicleReportExpiresFromArrival(t *testing.T) {
	service := newTestService(t)
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)
	futureCheckAt := now.Add(maxReportAge)
	state, err := service.ApplyReport(
		modelLive.State{},
		busReport(futureCheckAt, modelLive.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44}),
		now,
	)
	if err != nil {
		t.Fatalf("apply clamped future report: %v", err)
	}

	if !state.LastMovement.StartsAt.Equal(now) {
		t.Fatalf("vehicle check starts at %v, want arrival time %v", state.LastMovement.StartsAt, now)
	}
	if want := now.Add(maxReportAge); !state.LastMovement.TrustedUntil.Equal(want) {
		t.Fatalf("vehicle trusted until %v, want %v", state.LastMovement.TrustedUntil, want)
	}
	if snapshot := service.Snapshot(state, now.Add(maxReportAge)); snapshot.Vehicles.IsPresent() {
		t.Fatalf("vehicle report remained trusted after 60 seconds: %+v", snapshot.Vehicles)
	}
}

func TestEmptyAndUnknownAndStale(t *testing.T) {
	service := newTestService(t)
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)

	// Empty vehicle report -> trusted empty slice
	state, err := service.ApplyReport(modelLive.State{}, busReport(now), now)
	if err != nil {
		t.Fatalf("empty vehicle report: %v", err)
	}
	trustedVehicles, hasVehicles := service.Snapshot(state, now).Vehicles.Get()
	if !hasVehicles || len(trustedVehicles.Vehicles) != 0 {
		t.Errorf("empty vehicle report should give empty slice, got %+v", trustedVehicles)
	}

	// Unknown car park number -> trusted empty map
	state, err = service.ApplyReport(modelLive.State{}, carParkReport(now, false, carpark.CarPark{ID: 5, FreeSpots: mo.None[int]()}), now)
	if err != nil {
		t.Fatalf("unknown car park report: %v", err)
	}
	trustedCarParks, hasCarParks := service.Snapshot(state, now).CarParks.Get()
	if !hasCarParks || len(trustedCarParks.CarParks) != 0 {
		t.Errorf("unknown number should give empty map, got %+v", trustedCarParks)
	}

	// Stale report before any valid report leaves LastCarPark absent
	oldDate := now.Add(-10 * time.Second)
	emptyState, err := service.ApplyReport(modelLive.State{}, carParkReport(oldDate, true, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}), now)
	if err != nil {
		t.Fatalf("stale report on empty state: %v", err)
	}
	if service.Snapshot(emptyState, now).CarParks.IsPresent() || emptyState.LastCarPark.IsPresent() {
		t.Errorf("stale report before any valid report should keep LastCarPark absent, got %+v", emptyState.LastCarPark)
	}

	// Stale report with older date after a valid report stops numbers immediately
	state, err = service.ApplyReport(state, carParkReport(oldDate, true, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}), now)
	if err != nil {
		t.Fatalf("stale report with older date: %v", err)
	}
	if service.Snapshot(state, now).CarParks.IsPresent() {
		t.Errorf("stale report should omit carParks")
	}
	storedReport, hasStored := state.LastCarPark.Get()
	if !hasStored || !storedReport.IsStale || !storedReport.UpdatedAt.Equal(now) {
		t.Errorf("stale report should only mark the stored report stale, got %+v", state.LastCarPark)
	}
}

func TestApplyCarParkReportNormalizesBeforeStoring(t *testing.T) {
	service := newTestService(t)
	updatedAt := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)
	report := carParkReport(updatedAt, false, carpark.CarPark{
		ID: 5, FreeSpots: mo.Some(308), Name: mo.Some("G4\x00"),
	})
	state, err := service.ApplyReport(modelLive.State{}, report, updatedAt)
	if err != nil {
		t.Fatalf("apply car park report: %v", err)
	}

	storedReport, hasStoredReport := state.LastCarPark.Get()
	if !hasStoredReport {
		t.Fatal("state has no car park report")
	}
	if len(storedReport.CarParks) != 1 {
		t.Fatalf("stored car parks = %+v, want one", storedReport.CarParks)
	}
	for _, storedCarPark := range storedReport.CarParks {
		if storedCarPark.FreeSpots.OrElse(0) != 308 || storedCarPark.Name.IsPresent() {
			t.Fatalf("stored car park = %+v, want count 308 without name", storedCarPark)
		}
	}
}

func TestNextExpiry(t *testing.T) {
	service := newTestService(t)
	baseTime := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)

	state, err := service.ApplyReport(
		modelLive.State{},
		busReport(baseTime, modelLive.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44}),
		baseTime,
	)
	if err != nil {
		t.Fatalf("apply vehicles: %v", err)
	}
	carParkTime := baseTime.Add(30 * time.Second)
	state, err = service.ApplyReport(state, carParkReport(carParkTime, false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}), carParkTime)
	if err != nil {
		t.Fatalf("apply car parks: %v", err)
	}

	next, hasNext := service.NextExpiry(state, baseTime).Get()
	if !hasNext {
		t.Fatal("expected next expiry")
	}
	vehicleExpiry := state.LastMovement.TrustedUntil
	if !next.Equal(vehicleExpiry) {
		t.Errorf("expected vehicle expiry (earlier), got %v", next)
	}

	now := baseTime.Add(61 * time.Second)
	next, hasNext = service.NextExpiry(state, now).Get()
	if !hasNext {
		t.Fatal("expected next expiry")
	}
	carParkExpiry := carParkTime.Add(60 * time.Second).Truncate(time.Millisecond)
	if !next.Equal(carParkExpiry) {
		t.Errorf("expected car park expiry %v, got %v", carParkExpiry, next)
	}

	now = now.Add(31 * time.Second)
	next, hasNext = service.NextExpiry(state, now).Get()
	if hasNext {
		t.Errorf("expected no next expiry, got %v", next)
	}
}

func TestFutureCarParkReportIsClamped(t *testing.T) {
	service := NewService(routes.NewNetwork(nil), carparks.NewService())
	arrival := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)
	report := carParkReport(arrival.Add(30*time.Second), false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)})
	state, err := service.ApplyReport(modelLive.State{}, report, arrival)
	if err != nil {
		t.Fatalf("apply clamped car park report: %v", err)
	}

	trustedCarParks, isTrusted := service.Snapshot(state, arrival).CarParks.Get()
	if !isTrusted {
		t.Fatal("future car park report was not trusted after clamping")
	}
	want := arrival.Add(60 * time.Second)
	if !trustedCarParks.TrustedUntil.Equal(want) {
		t.Errorf("trustedUntil = %v, want %v", trustedCarParks.TrustedUntil, want)
	}
}

func TestCarParkReportWithSameUpdatedAtIsAccepted(t *testing.T) {
	service := newTestService(t)
	updatedAt := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)
	state, err := service.ApplyReport(
		modelLive.State{},
		carParkReport(updatedAt, false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(301)}),
		updatedAt,
	)
	if err != nil {
		t.Fatalf("apply first car park report: %v", err)
	}

	state, err = service.ApplyReport(
		state,
		carParkReport(updatedAt, false, carpark.CarPark{ID: 5, FreeSpots: mo.Some(308)}),
		updatedAt,
	)
	if err != nil {
		t.Fatalf("apply car park report with unchanged updatedAt: %v", err)
	}

	storedReport, hasStoredReport := state.LastCarPark.Get()
	storedCarPark, hasStoredCarPark := lo.First(storedReport.CarParks)
	if !hasStoredReport || !hasStoredCarPark || storedCarPark.FreeSpots.OrElse(0) != 308 {
		t.Fatalf("stored report = %+v, want the accepted report with 308 free spots", storedReport)
	}
}

func newTestService(t *testing.T) *Service {
	t.Helper()
	return NewService(routes.NewNetwork(generatedRoutes.Variants), carparks.NewService())
}

func busReport(checkedAt time.Time, rows ...modelLive.UpstreamVehicle) modelLive.Report {
	return modelLive.Report{Vehicles: mo.Some(modelLive.VehicleReport{CheckedAt: checkedAt, Rows: rows})}
}

func carParkReport(updatedAt time.Time, isStale bool, carParks ...carpark.CarPark) modelLive.Report {
	return modelLive.Report{CarParks: mo.Some(carpark.Report{UpdatedAt: updatedAt, IsStale: isStale, CarParks: carParks})}
}

func mustMarshal(t *testing.T, value any) []byte {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatalf("marshal JSON: %v", err)
	}
	return data
}
