package live

// Broadcaster fans out the current trusted live snapshot to all subscribers without blocking on slow
// readers, and wakes on a timer whenever a trusted vehicle or car park part expires.

import (
	"fmt"
	"sync"
	"time"

	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
)

// Broadcaster publishes the latest trusted live snapshot to each subscriber without waiting for readers.
type Broadcaster struct {
	service      *Service
	mutex        sync.Mutex
	state        modelLive.State
	nextExpiryAt time.Time
	subscribers  map[uint64]chan modelLive.Snapshot
	nextID       uint64
	version      int64
	wake         chan struct{}
	done         chan struct{}
	stopped      chan struct{}
	closed       bool
}

// NewBroadcaster starts a timer loop that broadcasts report expiries without another publish.
func NewBroadcaster(service *Service) *Broadcaster {
	broadcaster := &Broadcaster{
		service:     service,
		subscribers: make(map[uint64]chan modelLive.Snapshot),
		wake:        make(chan struct{}, 1),
		done:        make(chan struct{}),
		stopped:     make(chan struct{}),
	}
	go broadcaster.expiryLoop()
	return broadcaster
}

// Publish trusts state already accepted by Service, replaces the current state and sends its trusted snapshot to every
// subscriber.
func (broadcaster *Broadcaster) Publish(state modelLive.State) {
	broadcaster.mutex.Lock()
	defer broadcaster.mutex.Unlock()
	broadcaster.publish(state)
}

func (broadcaster *Broadcaster) publishVersioned(version int64, state modelLive.State) {
	broadcaster.mutex.Lock()
	defer broadcaster.mutex.Unlock()
	if broadcaster.closed {
		return
	}
	if version <= broadcaster.version {
		return
	}
	broadcaster.version = version
	broadcaster.publish(state)
}

func (broadcaster *Broadcaster) publish(state modelLive.State) {
	if broadcaster.closed {
		return
	}
	broadcaster.state = state
	broadcaster.publishLocked(time.Now())
}

// Apply updates the stored state and broadcasts its current snapshot, even when it refuses the report.
func (broadcaster *Broadcaster) Apply(report modelLive.Report, now time.Time) error {
	broadcaster.mutex.Lock()
	defer broadcaster.mutex.Unlock()
	if broadcaster.closed {
		return nil
	}
	nextState, err := broadcaster.service.ApplyReport(broadcaster.state, report, now)
	broadcaster.state = nextState
	broadcaster.publishLocked(time.Now())
	if err != nil {
		return fmt.Errorf("service.ApplyReport: %w", err)
	}
	return nil
}

func (broadcaster *Broadcaster) publishLocked(now time.Time) {
	snapshot := broadcaster.service.Snapshot(broadcaster.state, now)
	broadcaster.nextExpiryAt = broadcaster.expiryNotificationTime(now)
	for _, updates := range broadcaster.subscribers {
		replaceLatestSnapshot(updates, snapshot)
	}
	select {
	case broadcaster.wake <- struct{}{}:
	default:
	}
}

// expiryNotificationTime returns when to broadcast the next expiration of the current state.
func (broadcaster *Broadcaster) expiryNotificationTime(now time.Time) time.Time {
	nextExpiry, hasExpiry := broadcaster.service.NextExpiry(broadcaster.state, now).Get()
	if !hasExpiry {
		return time.Time{}
	}
	// Notify just after the trust limit, when the expired part is omitted from the snapshot.
	return nextExpiry.Add(expiryNotificationDelay)
}

// Subscribe returns a buffered stream of snapshots and an idempotent cancellation function.
func (broadcaster *Broadcaster) Subscribe() (<-chan modelLive.Snapshot, func()) {
	broadcaster.mutex.Lock()
	defer broadcaster.mutex.Unlock()

	updates := make(chan modelLive.Snapshot, 1)
	if broadcaster.closed {
		close(updates)
		return updates, func() {}
	}
	broadcaster.nextID++
	subscriberID := broadcaster.nextID
	broadcaster.subscribers[subscriberID] = updates
	replaceLatestSnapshot(updates, broadcaster.service.Snapshot(broadcaster.state, time.Now()))
	return updates, func() { broadcaster.cancelSubscription(subscriberID) }
}

// Close closes subscribers and waits for the expiry loop to stop.
func (broadcaster *Broadcaster) Close() {
	broadcaster.closeSubscribers()
	<-broadcaster.stopped
}

func (broadcaster *Broadcaster) closeSubscribers() {
	broadcaster.mutex.Lock()
	defer broadcaster.mutex.Unlock()
	if broadcaster.closed {
		return
	}
	broadcaster.closed = true
	close(broadcaster.done)
	for _, updates := range broadcaster.subscribers {
		close(updates)
	}
	broadcaster.subscribers = nil
}

func (broadcaster *Broadcaster) cancelSubscription(subscriberID uint64) {
	broadcaster.mutex.Lock()
	defer broadcaster.mutex.Unlock()
	updates, exists := broadcaster.subscribers[subscriberID]
	if !exists {
		return
	}
	delete(broadcaster.subscribers, subscriberID)
	close(updates)
}

func (broadcaster *Broadcaster) expiryLoop() {
	defer close(broadcaster.stopped)
	for {
		nextExpiryAt := broadcaster.expiryDeadline()
		if nextExpiryAt.IsZero() {
			select {
			case <-broadcaster.done:
				return
			case <-broadcaster.wake:
				continue
			}
		}

		delay := time.Until(nextExpiryAt)
		if delay < 0 {
			delay = 0
		}
		timer := time.NewTimer(delay)
		select {
		case <-broadcaster.done:
			timer.Stop()
			return
		case <-broadcaster.wake:
			timer.Stop()
		case <-timer.C:
			broadcaster.publishExpiry()
		}
	}
}

func (broadcaster *Broadcaster) expiryDeadline() time.Time {
	broadcaster.mutex.Lock()
	defer broadcaster.mutex.Unlock()
	return broadcaster.nextExpiryAt
}

func (broadcaster *Broadcaster) publishExpiry() {
	broadcaster.mutex.Lock()
	defer broadcaster.mutex.Unlock()
	if broadcaster.closed {
		return
	}
	now := time.Now()
	snapshot := broadcaster.service.Snapshot(broadcaster.state, now)
	broadcaster.nextExpiryAt = broadcaster.expiryNotificationTime(now)
	for _, updates := range broadcaster.subscribers {
		replaceLatestSnapshot(updates, snapshot)
	}
}

func replaceLatestSnapshot(updates chan modelLive.Snapshot, snapshot modelLive.Snapshot) {
	select {
	case updates <- snapshot:
		return
	default:
	}
	select {
	case <-updates:
	default:
	}
	select {
	case updates <- snapshot:
	default:
	}
}
