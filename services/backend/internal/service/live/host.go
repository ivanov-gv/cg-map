package live

import (
	"context"
	"fmt"
	"log"
	"sync"
	"time"

	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/failurelog"
)

const (
	maxReportClockDifference = 30 * time.Second
	hostPollInterval         = time.Second
)

// Store loads and atomically updates the newest saved live state across instances.
type Store interface {
	Load(context.Context) (Saved, error)
	// Update uses the newest state and increments Version once for every update.
	Update(context.Context, func(modelLive.State) modelLive.State) (Saved, error)
}

// Saved is shared live state; each update increments Version once.
type Saved struct {
	Version int64
	State   modelLive.State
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
	reportFailureReporter failurelog.FailureReporter
}

// NewHost creates a host that applies reports and shares state through store.
func NewHost(store Store, liveService *Service, broadcaster *Broadcaster, now func() time.Time) *Host {
	return &Host{
		store:                 store,
		service:               liveService,
		broadcaster:           broadcaster,
		now:                   now,
		logf:                  log.Printf,
		loadFailureReporter:   failurelog.NewFailureReporter("live state: store failed", "live state: store recovered"),
		updateFailureReporter: failurelog.NewFailureReporter("live state: store failed", "live state: store recovered"),
		reportFailureReporter: failurelog.NewFailureReporter("live report: part refused", "live report: accepted"),
	}
}

// Accept applies a home report to the newest saved state and publishes it.
func (host *Host) Accept(ctx context.Context, report modelLive.Report) error {
	vehicleReport, hasVehicleReport := report.Vehicles.Get()
	if hasVehicleReport && vehicleReport.CheckedAt.Sub(host.now()).Abs() > maxReportClockDifference {
		return ErrReportTimeMismatch
	}

	var reportErr error
	saved, err := host.store.Update(ctx, func(state modelLive.State) modelLive.State {
		nextState, applyErr := host.service.ApplyReport(state, report, host.now())
		reportErr = applyErr
		return nextState
	})
	if err != nil {
		host.recordStoreOutcome(&host.updateFailureReporter, err)
		return fmt.Errorf("host.store.Update [hasVehicles=%t, hasCarParks=%t]: %w", report.Vehicles.IsPresent(), report.CarParks.IsPresent(), err)
	}
	host.recordStoreOutcome(&host.updateFailureReporter, nil)
	host.recordReportOutcome(reportErr)
	host.publish(saved)
	return nil
}

// Run loads shared state before serving updates, then polls once per second.
func (host *Host) Run(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	ticker := time.NewTicker(hostPollInterval)
	defer ticker.Stop()
	for {
		host.refresh(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// refresh loads and publishes shared state.
func (host *Host) refresh(ctx context.Context) {
	saved, err := host.store.Load(ctx)
	if err != nil {
		if ctx.Err() == nil {
			host.recordStoreOutcome(&host.loadFailureReporter, err)
		}
		return
	}
	host.recordStoreOutcome(&host.loadFailureReporter, nil)
	host.publish(saved)
}

func (host *Host) publish(saved Saved) {
	host.broadcaster.publishVersioned(saved.Version, saved.State)
}

func (host *Host) recordStoreOutcome(reporter *failurelog.FailureReporter, err error) {
	logLine := host.storeFailureLogLine(reporter, err)
	if logLine != "" {
		host.logf("%s", logLine)
	}
}

func (host *Host) recordReportOutcome(err error) {
	host.failureMutex.Lock()
	defer host.failureMutex.Unlock()
	if logLine := host.reportFailureReporter.RecordOutcome(err, host.now()); logLine != "" {
		host.logf("%s", logLine)
	}
}

func (host *Host) storeFailureLogLine(reporter *failurelog.FailureReporter, err error) string {
	host.failureMutex.Lock()
	defer host.failureMutex.Unlock()
	return reporter.RecordOutcome(err, host.now())
}
