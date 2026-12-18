package live

import (
	"context"
	"fmt"
	"log"
	"sync"
	"time"

	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/failurelog"
	"github.com/samber/mo"
)

const (
	maxReportClockDifference = 30 * time.Second
	hostRefreshInterval      = 15 * time.Second
)

// Store loads and atomically updates the newest saved live state across instances.
type Store interface {
	Load(context.Context) (modelLive.Saved, error)
	// Update uses the newest state and increments Version once for every update.
	Update(context.Context, func(modelLive.State) modelLive.State) (modelLive.Saved, error)
	// SavedVersions emits saved state versions and closes when the context ends.
	SavedVersions(context.Context) <-chan int64
}

// Host accepts home reports and shares live state between instances.
type Host struct {
	store       Store
	service     *Service
	broadcaster *Broadcaster
	now         func() time.Time
	logf        func(string, ...any)

	failureMutex          sync.Mutex
	loadFailureReporter   failurelog.FailureReporter
	updateFailureReporter failurelog.FailureReporter
	vehicleReportReporter failurelog.FailureReporter
	carParkReportReporter failurelog.FailureReporter
}

// NewHost creates a host that applies reports and shares state through store.
func NewHost(store Store, liveService *Service, broadcaster *Broadcaster, now func() time.Time) *Host {
	return &Host{
		store:                 store,
		service:               liveService,
		broadcaster:           broadcaster,
		now:                   now,
		logf:                  log.Printf,
		loadFailureReporter:   failurelog.NewFailureReporter("live state: load failed", "live state: load recovered"),
		updateFailureReporter: failurelog.NewFailureReporter("live state: update failed", "live state: update recovered"),
		vehicleReportReporter: failurelog.NewFailureReporter("live report: part refused (vehicles)", "live report: accepted (vehicles)"),
		carParkReportReporter: failurelog.NewFailureReporter("live report: part refused (car parks)", "live report: accepted (car parks)"),
	}
}

// Accept applies a home report to the newest saved state and publishes it.
func (host *Host) Accept(ctx context.Context, report modelLive.Report) error {
	vehicleReport, hasVehicleReport := report.Vehicles.Get()
	if hasVehicleReport {
		checkedAtNow := host.now()
		if vehicleReport.CheckedAt.Sub(checkedAtNow).Abs() > maxReportClockDifference {
			return fmt.Errorf("vehicle report clock [checkedAt=%s, now=%s]: %w", vehicleReport.CheckedAt, checkedAtNow, ErrReportTimeMismatch)
		}
	}

	var vehicleErr error
	var carParkErr error
	saved, err := host.store.Update(ctx, func(state modelLive.State) modelLive.State {
		nextState := state
		now := host.now()
		if vehicleReport, hasVehicleReport := report.Vehicles.Get(); hasVehicleReport {
			nextState, vehicleErr = host.service.ApplyReport(nextState, modelLive.Report{Vehicles: mo.Some(vehicleReport)}, now)
		}
		if carParkReport, hasCarParkReport := report.CarParks.Get(); hasCarParkReport {
			nextState, carParkErr = host.service.ApplyReport(nextState, modelLive.Report{CarParks: mo.Some(carParkReport)}, now)
		}
		return nextState
	})
	if err != nil {
		host.recordOutcome(&host.updateFailureReporter, err)
		return fmt.Errorf("host.store.Update [hasVehicles=%t, hasCarParks=%t]: %w", report.Vehicles.IsPresent(), report.CarParks.IsPresent(), err)
	}
	host.recordOutcome(&host.updateFailureReporter, nil)
	if hasVehicleReport {
		host.recordOutcome(&host.vehicleReportReporter, vehicleErr)
	}
	if report.CarParks.IsPresent() {
		host.recordOutcome(&host.carParkReportReporter, carParkErr)
	}
	host.publish(saved)
	return nil
}

// Run refreshes shared state on saved version notifications and every 15 seconds as a reconnect fallback; viewers
// connected before the first load see neither buses nor car parks, then the full state when loading completes.
func (host *Host) Run(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	savedVersions := host.store.SavedVersions(ctx)
	ticker := time.NewTicker(hostRefreshInterval)
	defer ticker.Stop()
	host.refresh(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case _, isOpen := <-savedVersions:
			if !isOpen {
				if ctx.Err() != nil {
					return
				}
				savedVersions = nil
				continue
			}
			host.refresh(ctx)
		case <-ticker.C:
			host.refresh(ctx)
		}
	}
}

// refresh loads and publishes shared state.
func (host *Host) refresh(ctx context.Context) {
	saved, err := host.store.Load(ctx)
	if err != nil {
		if ctx.Err() == nil {
			host.recordOutcome(&host.loadFailureReporter, err)
		}
		return
	}
	host.recordOutcome(&host.loadFailureReporter, nil)
	host.publish(saved)
}

func (host *Host) publish(saved modelLive.Saved) {
	host.broadcaster.publishVersioned(saved.Version, saved.State)
}

func (host *Host) recordOutcome(reporter *failurelog.FailureReporter, err error) {
	logLine := host.outcomeLogLine(reporter, err)
	if logLine != "" {
		host.logf("%s", logLine)
	}
}

func (host *Host) outcomeLogLine(reporter *failurelog.FailureReporter, err error) string {
	host.failureMutex.Lock()
	defer host.failureMutex.Unlock()
	return reporter.RecordOutcome(err, host.now())
}
