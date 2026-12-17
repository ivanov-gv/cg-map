package live

import (
	"context"
	"log"
	"sync"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/failurelog"
	"github.com/samber/mo"
)

const vehicleCheckTimeout = 8 * time.Second

// Checker reads vehicle and car park reports concurrently, so either part can fail independently.
type Checker struct {
	vehicleSource vehicles.Source
	carParkSource CarParkSource
	now           func() time.Time
	logf          func(format string, arguments ...any)

	vehicleFailureReporter failurelog.FailureReporter
	carParkFailureReporter failurelog.FailureReporter
}

// NewChecker creates a checker that timestamps successful vehicle reports with now.
func NewChecker(vehicleSource vehicles.Source, carParkSource CarParkSource, now func() time.Time) *Checker {
	return &Checker{
		vehicleSource:          vehicleSource,
		carParkSource:          carParkSource,
		now:                    now,
		logf:                   log.Printf,
		vehicleFailureReporter: failurelog.NewFailureReporter("vehicles: refresh failed", "vehicles: check recovered"),
		carParkFailureReporter: failurelog.NewFailureReporter("car parks: refresh failed", "car parks: check recovered"),
	}
}

// Check reads both sources at once; a failed or timed-out part is left nil in the report.
func (checker *Checker) Check(ctx context.Context) modelLive.Report {
	checkContext, cancelCheck := context.WithTimeout(ctx, vehicleCheckTimeout)
	defer cancelCheck()

	var vehicleRows []modelLive.UpstreamVehicle
	var vehicleErr error
	var carParkReport carpark.Report
	var carParkErr error
	var checks sync.WaitGroup
	checks.Add(1)
	go func() {
		defer checks.Done()
		vehicleRows, vehicleErr = checker.vehicleSource.Vehicles(checkContext)
	}()
	checks.Add(1)
	go func() {
		defer checks.Done()
		carParkContext, cancel := context.WithTimeout(checkContext, carParkCheckTimeout)
		defer cancel()
		carParkReport, carParkErr = checker.carParkSource.CarParks(carParkContext)
	}()
	checks.Wait()

	var report modelLive.Report
	vehicleCheckedAt := checker.now()
	if logLine := checker.vehicleFailureReporter.RecordOutcome(vehicleErr, vehicleCheckedAt); logLine != "" {
		checker.logf("%s", logLine)
	}
	if vehicleErr == nil {
		report.Vehicles = mo.Some(modelLive.VehicleReport{CheckedAt: vehicleCheckedAt, Rows: vehicleRows})
	}
	if logLine := checker.carParkFailureReporter.RecordOutcome(carParkErr, checker.now()); logLine != "" {
		checker.logf("%s", logLine)
	}
	if carParkErr == nil {
		report.CarParks = mo.Some(carParkReport)
	}
	return report
}
