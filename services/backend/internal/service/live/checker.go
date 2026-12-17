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

	reporterMutex          sync.Mutex
	vehicleFailureReporter failurelog.FailureReporter
	carParkFailureReporter failurelog.FailureReporter
}

type checkResult struct {
	vehicleRows []modelLive.UpstreamVehicle
	carPark     carpark.Report
	isVehicle   bool
	err         error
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

	results := make(chan checkResult)
	go func() {
		rows, err := checker.vehicleSource.Vehicles(checkContext)
		results <- checkResult{vehicleRows: rows, isVehicle: true, err: err}
	}()
	go func() {
		carParkContext, cancel := context.WithTimeout(checkContext, carParkCheckTimeout)
		defer cancel()
		report, err := checker.carParkSource.CarParks(carParkContext)
		results <- checkResult{carPark: report, err: err}
	}()

	var report modelLive.Report
	for range 2 {
		result := <-results
		now := checker.now()
		if logLine := checker.recordOutcome(result.isVehicle, result.err, now); logLine != "" {
			checker.logf("%s", logLine)
		}
		if result.err != nil {
			continue
		}
		if result.isVehicle {
			report.Vehicles = mo.Some(modelLive.VehicleReport{CheckedAt: now, Rows: result.vehicleRows})
		} else {
			report.CarParks = mo.Some(result.carPark)
		}
	}
	return report
}

func (checker *Checker) recordOutcome(isVehicle bool, err error, now time.Time) string {
	checker.reporterMutex.Lock()
	defer checker.reporterMutex.Unlock()
	if isVehicle {
		return checker.vehicleFailureReporter.RecordOutcome(err, now)
	}
	return checker.carParkFailureReporter.RecordOutcome(err, now)
}
