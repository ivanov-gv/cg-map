package live

import (
	"context"
	"fmt"
	"log"
	"sync"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/failurelog"
	"github.com/samber/mo"
)

// CarParkSource reads one car park report and must honor context cancellation.
type CarParkSource interface {
	CarParks(ctx context.Context) (carpark.Report, error)
}

// Collector starts a background car park check alongside each shared vehicle check and applies
// both reports to the broadcaster. It implements vehicles.Source so the transport endpoints
// and the live stream share one vehicle request without letting car parks delay vehicles.
type Collector struct {
	vehicleSource vehicles.Source
	carParkSource CarParkSource
	broadcaster   *Broadcaster
	logf          func(format string, arguments ...any)

	vehicleFailureMutex sync.Mutex
	vehicleFailures     failurelog.FailureReporter

	carParkMutex          sync.Mutex
	carParkRequestRunning bool
	carParkFailures       failurelog.FailureReporter
}

// NewCollector creates a collector that reads vehicles and car parks and publishes accepted reports to broadcaster.
func NewCollector(
	vehicleSource vehicles.Source,
	carParkSource CarParkSource,
	broadcaster *Broadcaster,
) *Collector {
	return &Collector{
		vehicleSource:   vehicleSource,
		carParkSource:   carParkSource,
		broadcaster:     broadcaster,
		logf:            log.Printf,
		vehicleFailures: failurelog.NewFailureReporter("live vehicles: report refused", "live vehicles: report accepted"),
		carParkFailures: failurelog.NewFailureReporter("car parks: refresh failed", "car parks: check recovered"),
	}
}

// Vehicles starts a background car park check with its own 5-second deadline and returns the vehicle rows as soon as
// the upstream answers, without waiting for car parks.
func (collector *Collector) Vehicles(ctx context.Context) ([]modelLive.UpstreamVehicle, error) {
	collector.startCarParkCheck(ctx)
	rows, err := collector.vehicleSource.Vehicles(ctx)
	if err != nil {
		return nil, fmt.Errorf("vehicleSource.Vehicles: %w", err)
	}
	now := time.Now()
	report := modelLive.Report{
		Vehicles: mo.Some(modelLive.VehicleReport{CheckedAt: now, Rows: rows}),
	}
	applyErr := collector.broadcaster.Apply(report, now)
	if logLine := collector.recordVehicleOutcome(applyErr, now); logLine != "" {
		collector.logf("%s", logLine)
	}
	return rows, nil
}

func (collector *Collector) recordVehicleOutcome(err error, now time.Time) string {
	collector.vehicleFailureMutex.Lock()
	defer collector.vehicleFailureMutex.Unlock()
	return collector.vehicleFailures.RecordOutcome(err, now)
}

func (collector *Collector) startCarParkCheck(ctx context.Context) {
	if !collector.tryBeginCarParkRequest() {
		return
	}
	go collector.runCarParkCheck(context.WithoutCancel(ctx))
}

func (collector *Collector) tryBeginCarParkRequest() bool {
	collector.carParkMutex.Lock()
	defer collector.carParkMutex.Unlock()
	if collector.carParkRequestRunning {
		return false
	}
	collector.carParkRequestRunning = true
	return true
}

func (collector *Collector) finishCarParkRequest(outcomeErr error, now time.Time) string {
	collector.carParkMutex.Lock()
	defer collector.carParkMutex.Unlock()
	collector.carParkRequestRunning = false
	return collector.carParkFailures.RecordOutcome(outcomeErr, now)
}

func (collector *Collector) runCarParkCheck(parentContext context.Context) {
	var outcomeErr error
	now := time.Now()
	defer func() {
		if logLine := collector.finishCarParkRequest(outcomeErr, now); logLine != "" {
			collector.logf("%s", logLine)
		}
	}()

	carParkContext, cancel := context.WithTimeout(parentContext, carParkCheckTimeout)
	defer cancel()

	report, err := collector.carParkSource.CarParks(carParkContext)
	now = time.Now()
	if err != nil {
		outcomeErr = fmt.Errorf("carParkSource.CarParks [timeout=%s]: %w", carParkCheckTimeout, err)
		return
	}
	if applyErr := collector.broadcaster.Apply(modelLive.Report{CarParks: mo.Some(report)}, now); applyErr != nil {
		outcomeErr = fmt.Errorf("broadcaster.Apply: %w", applyErr)
	}
}
