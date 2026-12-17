package live

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
)

var errCheckerOffline = errors.New("checker source offline")

type checkerVehicleSourceFunc func(context.Context) ([]modelLive.UpstreamVehicle, error)

func (source checkerVehicleSourceFunc) Vehicles(ctx context.Context) ([]modelLive.UpstreamVehicle, error) {
	return source(ctx)
}

type checkerCarParkSourceFunc func(context.Context) (carpark.Report, error)

func (source checkerCarParkSourceFunc) CarParks(ctx context.Context) (carpark.Report, error) {
	return source(ctx)
}

func TestCheckerCallsSourcesConcurrently(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		started := make(chan time.Duration, 2)
		release := make(chan struct{})
		var releaseOnce sync.Once
		releaseSources := func() { releaseOnce.Do(func() { close(release) }) }
		defer releaseSources()

		vehicleSource := checkerVehicleSourceFunc(func(ctx context.Context) ([]modelLive.UpstreamVehicle, error) {
			deadline, hasDeadline := ctx.Deadline()
			if !hasDeadline {
				t.Error("vehicle source has no deadline")
			} else {
				started <- time.Until(deadline)
			}
			<-release
			return []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}}, nil
		})
		carParkSource := checkerCarParkSourceFunc(func(ctx context.Context) (carpark.Report, error) {
			deadline, hasDeadline := ctx.Deadline()
			if !hasDeadline {
				t.Error("car park source has no deadline")
			} else {
				started <- time.Until(deadline)
			}
			<-release
			return carpark.Report{UpdatedAt: time.Now()}, nil
		})
		checker := NewChecker(vehicleSource, carParkSource, time.Now)
		finished := make(chan modelLive.Report, 1)
		go func() { finished <- checker.Check(context.Background()) }()

		firstTimeout := <-started
		secondTimeout := <-started
		releaseSources()
		report := <-finished

		if firstTimeout != vehicleCheckTimeout && firstTimeout != carParkCheckTimeout {
			t.Errorf("first source timeout = %s, want %s or %s", firstTimeout, vehicleCheckTimeout, carParkCheckTimeout)
		}
		if secondTimeout != vehicleCheckTimeout && secondTimeout != carParkCheckTimeout {
			t.Errorf("second source timeout = %s, want %s or %s", secondTimeout, vehicleCheckTimeout, carParkCheckTimeout)
		}
		if firstTimeout == secondTimeout {
			t.Errorf("both source timeouts = %s, want distinct limits", firstTimeout)
		}
		if !report.Vehicles.IsPresent() || !report.CarParks.IsPresent() {
			t.Fatalf("concurrent check report = %+v, want both parts", report)
		}
	})
}

func TestCheckerTimestampsVehiclesBeforeSlowCarParks(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var vehicleAnsweredAt time.Time
		vehicleSource := checkerVehicleSourceFunc(func(context.Context) ([]modelLive.UpstreamVehicle, error) {
			vehicleAnsweredAt = time.Now()
			return []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}}, nil
		})
		carParkSource := checkerCarParkSourceFunc(func(context.Context) (carpark.Report, error) {
			time.Sleep(4 * time.Second)
			return carpark.Report{UpdatedAt: time.Now()}, nil
		})
		checker := NewChecker(vehicleSource, carParkSource, time.Now)

		report := checker.Check(context.Background())

		vehicleReport, hasVehicles := report.Vehicles.Get()
		if !hasVehicles || !report.CarParks.IsPresent() {
			t.Fatalf("check report = %+v, want both vehicles and car parks", report)
		}
		if !vehicleReport.CheckedAt.Equal(vehicleAnsweredAt) {
			t.Errorf("vehicle checked at %s, want vehicle answer time %s", vehicleReport.CheckedAt, vehicleAnsweredAt)
		}
	})
}

func TestCheckerKeepsSuccessfulPartWhenOtherTimesOut(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		startedAt := time.Now()
		vehicleSource := checkerVehicleSourceFunc(func(ctx context.Context) ([]modelLive.UpstreamVehicle, error) {
			<-ctx.Done()
			return nil, ctx.Err()
		})
		carParkSource := checkerCarParkSourceFunc(func(context.Context) (carpark.Report, error) {
			return carpark.Report{UpdatedAt: time.Now()}, nil
		})
		checker := NewChecker(vehicleSource, carParkSource, time.Now)

		report := checker.Check(context.Background())

		if report.Vehicles.IsPresent() || !report.CarParks.IsPresent() {
			t.Fatalf("check report = %+v, want only car parks", report)
		}
		if elapsed := time.Since(startedAt); elapsed != vehicleCheckTimeout {
			t.Errorf("check elapsed %s, want vehicle timeout %s", elapsed, vehicleCheckTimeout)
		}
	})
}

func TestCheckerKeepsVehiclesWhenCarParksTimeOut(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		startedAt := time.Now()
		vehicleSource := checkerVehicleSourceFunc(func(context.Context) ([]modelLive.UpstreamVehicle, error) {
			return []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}}, nil
		})
		carParkSource := checkerCarParkSourceFunc(func(ctx context.Context) (carpark.Report, error) {
			<-ctx.Done()
			return carpark.Report{}, ctx.Err()
		})
		checker := NewChecker(vehicleSource, carParkSource, time.Now)

		report := checker.Check(context.Background())

		if !report.Vehicles.IsPresent() || report.CarParks.IsPresent() {
			t.Fatalf("check report = %+v, want only vehicles", report)
		}
		if elapsed := time.Since(startedAt); elapsed != carParkCheckTimeout {
			t.Errorf("check elapsed %s, want car park timeout %s", elapsed, carParkCheckTimeout)
		}
	})
}

func TestCheckerKeepsSuccessfulPartWhenOtherFails(t *testing.T) {
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)
	tests := []struct {
		name         string
		vehicleErr   error
		carParkErr   error
		wantVehicles bool
		wantCarParks bool
	}{
		{name: "vehicle source fails", vehicleErr: errCheckerOffline, wantCarParks: true},
		{name: "car park source fails", carParkErr: errCheckerOffline, wantVehicles: true},
	}
	for _, testCase := range tests {
		t.Run(testCase.name, func(t *testing.T) {
			vehicleSource := checkerVehicleSourceFunc(func(context.Context) ([]modelLive.UpstreamVehicle, error) {
				return []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}}, testCase.vehicleErr
			})
			carParkSource := checkerCarParkSourceFunc(func(context.Context) (carpark.Report, error) {
				return carpark.Report{UpdatedAt: now}, testCase.carParkErr
			})
			checker := NewChecker(vehicleSource, carParkSource, func() time.Time { return now })

			report := checker.Check(context.Background())

			if report.Vehicles.IsPresent() != testCase.wantVehicles || report.CarParks.IsPresent() != testCase.wantCarParks {
				t.Fatalf("check report = %+v", report)
			}
		})
	}
}

func TestCheckerRateLimitsLogsForEachSourceAndLogsRecovery(t *testing.T) {
	now := time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC)
	vehicleFails, carParksFail := true, true
	vehicleSource := checkerVehicleSourceFunc(func(context.Context) ([]modelLive.UpstreamVehicle, error) {
		if vehicleFails {
			return nil, errCheckerOffline
		}
		return []modelLive.UpstreamVehicle{}, nil
	})
	carParkSource := checkerCarParkSourceFunc(func(context.Context) (carpark.Report, error) {
		if carParksFail {
			return carpark.Report{}, errCheckerOffline
		}
		return carpark.Report{UpdatedAt: now}, nil
	})
	checker := NewChecker(vehicleSource, carParkSource, func() time.Time { return now })
	var logs []string
	checker.logf = func(format string, arguments ...any) {
		logs = append(logs, fmt.Sprintf(format, arguments...))
	}

	checker.Check(context.Background())
	checker.Check(context.Background())
	now = now.Add(time.Minute)
	checker.Check(context.Background())
	vehicleFails, carParksFail = false, false
	checker.Check(context.Background())

	if len(logs) != 6 {
		t.Fatalf("logs = %q, want first failures, rate-limited reports, and recoveries for both parts", logs)
	}
	if !strings.Contains(logs[2], "(1 more failures") || !strings.Contains(logs[3], "(1 more failures") {
		t.Errorf("rate-limited failures missing from logs %q", logs)
	}
	if !strings.Contains(logs[4], "recovered") || !strings.Contains(logs[5], "recovered") {
		t.Errorf("recoveries missing from logs %q", logs)
	}
}
