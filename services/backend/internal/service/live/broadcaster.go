package live

import (
	"sync"
	"time"
)

// Broadcaster publishes the latest live message to each subscriber without waiting for readers.
type Broadcaster struct {
	mutex        sync.Mutex
	state        State
	nextExpiryAt time.Time
	subscribers  map[uint64]chan Message
	nextID       uint64
	version      int64
	wake         chan struct{}
	done         chan struct{}
	stopped      chan struct{}
	closed       bool
}

// NewBroadcaster starts a timer loop that broadcasts report expiries without another publish.
func NewBroadcaster() *Broadcaster {
	broadcaster := &Broadcaster{
		subscribers: make(map[uint64]chan Message),
		wake:        make(chan struct{}, 1),
		done:        make(chan struct{}),
		stopped:     make(chan struct{}),
	}
	go broadcaster.expiryLoop()
	return broadcaster
}

// Publish replaces the state and sends its current message to every subscriber.
func (broadcaster *Broadcaster) Publish(state State) {
	broadcaster.mutex.Lock()
	defer broadcaster.mutex.Unlock()
	broadcaster.publish(state)
}

func (broadcaster *Broadcaster) publishVersioned(version int64, state State) {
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

func (broadcaster *Broadcaster) publish(state State) {
	if broadcaster.closed {
		return
	}
	now := time.Now()
	broadcaster.state = state
	message := state.Message(now)
	broadcaster.nextExpiryAt = state.nextExpiryAt(now)
	for _, updates := range broadcaster.subscribers {
		replaceLatestMessage(updates, message)
	}
	select {
	case broadcaster.wake <- struct{}{}:
	default:
	}
}

// Subscribe returns a buffered stream of messages and an idempotent cancellation function.
func (broadcaster *Broadcaster) Subscribe() (<-chan Message, func()) {
	broadcaster.mutex.Lock()
	defer broadcaster.mutex.Unlock()

	updates := make(chan Message, 1)
	if broadcaster.closed {
		close(updates)
		return updates, func() {}
	}
	broadcaster.nextID++
	subscriberID := broadcaster.nextID
	broadcaster.subscribers[subscriberID] = updates
	replaceLatestMessage(updates, broadcaster.state.Message(time.Now()))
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
	message := broadcaster.state.Message(now)
	broadcaster.nextExpiryAt = broadcaster.state.nextExpiryAt(now)
	for _, updates := range broadcaster.subscribers {
		replaceLatestMessage(updates, message)
	}
}

func replaceLatestMessage(updates chan Message, message Message) {
	select {
	case updates <- message:
		return
	default:
	}
	select {
	case <-updates:
	default:
	}
	select {
	case updates <- message:
	default:
	}
}
