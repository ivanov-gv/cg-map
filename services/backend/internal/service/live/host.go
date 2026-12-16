package live

import (
	"context"
	"fmt"
	"log"
	"sync"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/service"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
)

const (
	maxReportClockDifference = 30 * time.Second
	hostPollInterval         = time.Second
)

// Store loads and atomically updates the newest saved live state across instances.
type Store interface {
	Load(context.Context) (Saved, error)
	// Update uses the newest state and increments Version once for every update.
	Update(context.Context, func(State) State) (Saved, error)
}

// Saved is shared live state; each update increments Version once.
type Saved struct {
	Version int64
	State   State
}

// Host accepts home reports and shares live state between instances.
type Host struct {
	store       Store
	network     *routes.Network
	broadcaster *Broadcaster
	now         func() time.Time
	logf        func(string, ...any)

	failureMutex          sync.Mutex
	loadFailureReporter   service.FailureReporter
	updateFailureReporter service.FailureReporter
}

// NewHost creates a host that shares state through store and publishes to broadcaster.
func NewHost(store Store, network *routes.Network, broadcaster *Broadcaster, now func() time.Time) *Host {
	return &Host{
		store:                 store,
		network:               network,
		broadcaster:           broadcaster,
		now:                   now,
		logf:                  log.Printf,
		loadFailureReporter:   service.NewFailureReporter("live state: store failed", "live state: store recovered"),
		updateFailureReporter: service.NewFailureReporter("live state: store failed", "live state: store recovered"),
	}
}

// Accept applies a home report to the newest saved state and publishes it.
func (host *Host) Accept(ctx context.Context, report Report) error {
	if report.Vehicles != nil && report.Vehicles.CheckedAt.Sub(host.now()).Abs() > maxReportClockDifference {
		return ErrReportTimeMismatch
	}

	saved, err := host.store.Update(ctx, func(state State) State {
		reportAt := host.now()
		return Apply(state, host.network, report, reportAt)
	})
	if err != nil {
		host.recordStoreOutcome(&host.updateFailureReporter, err)
		return fmt.Errorf("update live state: %w", err)
	}
	host.recordStoreOutcome(&host.updateFailureReporter, nil)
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

func (host *Host) recordStoreOutcome(reporter *service.FailureReporter, err error) {
	logLine := host.storeFailureLogLine(reporter, err)
	if logLine != "" {
		host.logf("%s", logLine)
	}
}

func (host *Host) storeFailureLogLine(reporter *service.FailureReporter, err error) string {
	host.failureMutex.Lock()
	defer host.failureMutex.Unlock()
	return reporter.RecordOutcome(err, host.now())
}
