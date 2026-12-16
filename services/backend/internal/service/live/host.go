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
	homeSilenceLimit         = 30 * time.Second
	maxReportClockDifference = 30 * time.Second
	ownCheckInterval         = 13 * time.Second
	hostPollInterval         = time.Second
)

// Store loads and atomically updates the newest saved live state across instances.
type Store interface {
	Load(context.Context) (Saved, error)
	// Update uses the newest value; false means no save, and each save increments Version once.
	Update(context.Context, func(Saved) (Saved, bool)) (Saved, error)
}

// Saved is shared live state and coordination timestamps; each save increments Version once.
type Saved struct {
	Version          int64
	State            State
	LastHomeReportAt time.Time
	LastOwnCheckAt   time.Time
}

type reportChecker interface {
	Check(context.Context) Report
}

// Host stores live state, distributes reports between instances, and checks when home is silent.
type Host struct {
	store       Store
	checker     reportChecker
	network     *routes.Network
	broadcaster *Broadcaster
	now         func() time.Time
	logf        func(string, ...any)

	failureMutex          sync.Mutex
	loadFailureReporter   service.FailureReporter
	updateFailureReporter service.FailureReporter
	checks                sync.WaitGroup
}

// NewHost creates a host that shares state through store and publishes to broadcaster.
func NewHost(store Store, checker reportChecker, network *routes.Network, broadcaster *Broadcaster, now func() time.Time) *Host {
	return &Host{
		store:                 store,
		checker:               checker,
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

	saved, err := host.store.Update(ctx, func(saved Saved) (Saved, bool) {
		reportAt := host.now()
		saved.State = Apply(saved.State, host.network, report, reportAt)
		saved.LastHomeReportAt = reportAt
		return saved, true
	})
	if err != nil {
		host.recordStoreOutcome(&host.updateFailureReporter, err)
		return fmt.Errorf("update live state: %w", err)
	}
	host.recordStoreOutcome(&host.updateFailureReporter, nil)
	host.publish(saved)
	return nil
}

// Run loads shared state before serving updates, then polls and checks once per second.
func (host *Host) Run(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	defer host.checks.Wait()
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

// refresh loads and publishes shared state, then considers a due own check.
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
	host.checkWhenHomeIsSilent(ctx, saved)
}

func (host *Host) checkWhenHomeIsSilent(ctx context.Context, loaded Saved) {
	now := host.now()
	if !homeIsSilent(loaded.LastHomeReportAt, now) || !ownCheckIsDue(loaded.LastOwnCheckAt, now) {
		return
	}

	var claimed bool
	claimedState, err := host.store.Update(ctx, func(saved Saved) (Saved, bool) {
		now := host.now()
		canClaim := homeIsSilent(saved.LastHomeReportAt, now) && ownCheckIsDue(saved.LastOwnCheckAt, now)
		if !canClaim {
			claimed = false
			return saved, false
		}
		saved.LastOwnCheckAt = now
		claimed = true
		return saved, true
	})
	if err != nil {
		if ctx.Err() == nil {
			host.recordStoreOutcome(&host.updateFailureReporter, err)
		}
		return
	}
	host.recordStoreOutcome(&host.updateFailureReporter, nil)
	if !claimed || ctx.Err() != nil {
		return
	}
	host.checks.Add(1)
	go func() {
		defer host.checks.Done()
		host.checkAndSave(ctx, claimedState)
	}()
}

func (host *Host) checkAndSave(ctx context.Context, claimedState Saved) {
	report := host.checker.Check(ctx)
	if ctx.Err() != nil {
		return
	}

	var reportSaved bool
	saved, err := host.store.Update(ctx, func(saved Saved) (Saved, bool) {
		isClaimCurrent := saved.Version == claimedState.Version
		if !isClaimCurrent {
			reportSaved = false
			return saved, false
		}
		saved.State = Apply(saved.State, host.network, report, host.now())
		reportSaved = true
		return saved, true
	})
	if err != nil {
		if ctx.Err() == nil {
			host.recordStoreOutcome(&host.updateFailureReporter, err)
		}
		return
	}
	host.recordStoreOutcome(&host.updateFailureReporter, nil)
	if reportSaved {
		host.publish(saved)
	}
}

func homeIsSilent(lastHomeReportAt, now time.Time) bool {
	return lastHomeReportAt.IsZero() || now.Sub(lastHomeReportAt) > homeSilenceLimit
}

func ownCheckIsDue(lastOwnCheckAt, now time.Time) bool {
	return lastOwnCheckAt.IsZero() || now.Sub(lastOwnCheckAt) >= ownCheckInterval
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
