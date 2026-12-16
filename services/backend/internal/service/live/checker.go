package live

import (
	"context"
	"log"
	"sync"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/service"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
)

const (
	vehicleCheckTimeout = 8 * time.Second
	carParkCheckTimeout = 5 * time.Second
)

// Checker reads vehicle and car park reports concurrently, so either part can fail independently.
type Checker struct {
	vehicleSource vehicles.Source
	carParkSource CarParkSource
	now           func() time.Time
	logf          func(format string, arguments ...any)

	reporterMutex          sync.Mutex
	vehicleFailureReporter service.FailureReporter
	carParkFailureReporter service.FailureReporter
}

type checkResult struct {
	vehicleRows []vehicles.UpstreamVehicle
	carPark     carparks.Report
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
		vehicleFailureReporter: service.NewFailureReporter("vehicles: refresh failed", "vehicles: check recovered"),
		carParkFailureReporter: service.NewFailureReporter("car parks: refresh failed", "car parks: check recovered"),
	}
}

// Check reads both sources at once; a failed or timed-out part is left nil in the report.
func (checker *Checker) Check(ctx context.Context) Report {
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

	var report Report
	for completedParts := 0; completedParts < 2; completedParts++ {
		result := <-results
		now := checker.now()
		if logLine := checker.recordOutcome(result.isVehicle, result.err, now); logLine != "" {
			checker.logf("%s", logLine)
		}
		if result.err != nil {
			continue
		}
		if result.isVehicle {
			report.Vehicles = &VehicleReport{CheckedAt: now, Rows: result.vehicleRows}
		} else {
			report.CarParks = &result.carPark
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
