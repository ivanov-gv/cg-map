package live

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/samber/lo"
	"github.com/samber/mo"
)

func TestHostRejectsVehicleReportsOutsideServiceClock(t *testing.T) {
	liveService := newTestService(t)
	now := time.Now()
	for _, testCase := range []struct {
		name  string
		delta time.Duration
	}{
		{name: "behind", delta: -31 * time.Second},
		{name: "ahead", delta: 31 * time.Second},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			store := &memoryStore{}
			broadcaster := NewBroadcaster(liveService)
			defer broadcaster.Close()
			host := NewHost(store, liveService, broadcaster, func() time.Time { return now })

			err := host.Accept(context.Background(), busReport(now.Add(testCase.delta), modelLive.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44}))
			if !errors.Is(err, ErrReportTimeMismatch) {
				t.Fatalf("accept report error = %v, want %v", err, ErrReportTimeMismatch)
			}
			wantClockContext := fmt.Sprintf("vehicle report clock [checkedAt=%s, now=%s]", now.Add(testCase.delta), now)
			if !strings.Contains(err.Error(), wantClockContext) {
				t.Errorf("accept report error = %q, want context %q", err, wantClockContext)
			}
			if got := store.updateCalls.Load(); got != 0 {
				t.Errorf("store updates = %d, want none", got)
			}
		})
	}

	store := &memoryStore{}
	broadcaster := NewBroadcaster(liveService)
	defer broadcaster.Close()
	host := NewHost(store, liveService, broadcaster, func() time.Time { return now })
	if err := host.Accept(context.Background(), busReport(now.Add(-29*time.Second), modelLive.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44})); err != nil {
		t.Fatalf("accept report 29 seconds behind: %v", err)
	}
	if got := store.updateCalls.Load(); got != 1 {
		t.Errorf("store updates for accepted report = %d, want 1", got)
	}
}

func TestHostReportsFailuresForEachReportedPart(t *testing.T) {
	now := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	liveService := newTestService(t)
	store := &memoryStore{}
	broadcaster := NewBroadcaster(liveService)
	defer broadcaster.Close()
	logs := make(chan string, 10)
	host := NewHost(store, liveService, broadcaster, func() time.Time { return now })
	host.logf = func(format string, arguments ...any) {
		logs <- fmt.Sprintf(format, arguments...)
	}

	firstReport := modelLive.Report{
		Vehicles: mo.Some(modelLive.VehicleReport{
			CheckedAt: now,
			Rows:      []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
		}),
		CarParks: mo.Some(carpark.Report{UpdatedAt: now.Add(-maxReportAge - time.Second)}),
	}
	if err := host.Accept(context.Background(), firstReport); err != nil {
		t.Fatalf("accept report with refused car parks: %v", err)
	}

	secondReport := modelLive.Report{
		Vehicles: mo.Some(modelLive.VehicleReport{
			CheckedAt: now,
			Rows:      []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
		}),
		CarParks: mo.Some(carpark.Report{UpdatedAt: now.Add(time.Second)}),
	}
	if err := host.Accept(context.Background(), secondReport); err != nil {
		t.Fatalf("accept report with refused vehicles: %v", err)
	}

	var logOutput strings.Builder
	for len(logs) > 0 {
		fmt.Fprintln(&logOutput, <-logs)
	}
	if !strings.Contains(logOutput.String(), ErrReportOutOfOrder.Error()) {
		t.Errorf("logs = %q, want the vehicle refusal reason despite the car park failure", logOutput.String())
	}
}

func TestHostDoesNotRecoverAnOmittedVehicleReport(t *testing.T) {
	now := time.Now()
	liveService := newTestService(t)
	broadcaster := NewBroadcaster(liveService)
	defer broadcaster.Close()
	logs := make(chan string, 10)
	host := NewHost(&memoryStore{}, liveService, broadcaster, func() time.Time { return now })
	host.logf = func(format string, arguments ...any) {
		logs <- fmt.Sprintf(format, arguments...)
	}

	if err := host.Accept(context.Background(), busReport(now, modelLive.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44})); err != nil {
		t.Fatalf("accept initial vehicle report: %v", err)
	}
	if err := host.Accept(context.Background(), busReport(now, modelLive.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44})); err != nil {
		t.Fatalf("accept out-of-order vehicle report: %v", err)
	}
	if line := <-logs; !strings.Contains(line, ErrReportOutOfOrder.Error()) {
		t.Fatalf("vehicle failure log = %q, want the out-of-order reason", line)
	}

	carParkOnlyReport := modelLive.Report{CarParks: mo.Some(carpark.Report{UpdatedAt: now})}
	if err := host.Accept(context.Background(), carParkOnlyReport); err != nil {
		t.Fatalf("accept report without vehicles: %v", err)
	}
	select {
	case line := <-logs:
		t.Errorf("report without vehicles logged an unrelated outcome: %q", line)
	default:
	}
}

func TestNewHostContinuesStoredVehicleIDsAndDirections(t *testing.T) {
	liveService := newTestService(t)
	store := &memoryStore{}
	now := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	firstBroadcaster := NewBroadcaster(liveService)
	defer firstBroadcaster.Close()
	firstHost := NewHost(store, liveService, firstBroadcaster, func() time.Time { return now })

	firstReport := busReport(now, modelLive.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44})
	if err := firstHost.Accept(context.Background(), firstReport); err != nil {
		t.Fatalf("accept first vehicle report: %v", err)
	}
	now = now.Add(13 * time.Second)
	secondReport := busReport(now, modelLive.UpstreamVehicle{Route: "6A", Longitude: 19.2603, Latitude: 42.44})
	if err := firstHost.Accept(context.Background(), secondReport); err != nil {
		t.Fatalf("accept second vehicle report: %v", err)
	}

	secondBroadcaster := NewBroadcaster(liveService)
	defer secondBroadcaster.Close()
	secondHost := NewHost(store, liveService, secondBroadcaster, func() time.Time { return now })
	now = now.Add(13 * time.Second)
	thirdReport := busReport(now, modelLive.UpstreamVehicle{Route: "6A", Longitude: 19.2604, Latitude: 42.44})
	if err := secondHost.Accept(context.Background(), thirdReport); err != nil {
		t.Fatalf("accept vehicle report after restart: %v", err)
	}

	trustedVehicles, hasVehicles := liveService.Snapshot(store.saved.State, now).Vehicles.Get()
	vehicle, hasVehicle := lo.First(trustedVehicles.Vehicles)
	if !hasVehicles || !hasVehicle || len(trustedVehicles.Vehicles) != 1 || len(vehicle.Positions) == 0 {
		t.Fatalf("vehicles after restart = %v, want one", trustedVehicles.Vehicles)
	}
	if vehicle.ID != "1" {
		t.Errorf("vehicle ID after restart = %q, want stable ID 1", vehicle.ID)
	}
	lastPosition, hasLastPosition := lo.Last(vehicle.Positions)
	directionDegrees, hasDirection := lastPosition.DirectionDegrees.Get()
	if !hasLastPosition || !hasDirection || directionDegrees != 90.0 {
		t.Errorf("vehicle direction after restart = %v, want 90 degrees", directionDegrees)
	}
}

// runningHostPair owns two host lifecycles and their independent viewer streams.
type runningHostPair struct {
	firstHost     *Host
	secondHost    *Host
	firstUpdates  <-chan modelLive.Snapshot
	secondUpdates <-chan modelLive.Snapshot
}

// newRunningHostPair starts two hosts against one store and closes their resources with the test.
func newRunningHostPair(t *testing.T, store Store, liveService *Service) *runningHostPair {
	t.Helper()
	firstBroadcaster := NewBroadcaster(liveService)
	secondBroadcaster := NewBroadcaster(liveService)
	firstUpdates, cancelFirstUpdates := firstBroadcaster.Subscribe()
	secondUpdates, cancelSecondUpdates := secondBroadcaster.Subscribe()
	firstHost := NewHost(store, liveService, firstBroadcaster, time.Now)
	secondHost := NewHost(store, liveService, secondBroadcaster, time.Now)
	ctx, cancel := context.WithCancel(context.Background())
	firstFinished := make(chan struct{})
	secondFinished := make(chan struct{})
	go func() {
		firstHost.Run(ctx)
		close(firstFinished)
	}()
	go func() {
		secondHost.Run(ctx)
		close(secondFinished)
	}()
	synctest.Wait()
	t.Cleanup(func() {
		cancel()
		<-firstFinished
		<-secondFinished
		cancelFirstUpdates()
		cancelSecondUpdates()
		firstBroadcaster.Close()
		secondBroadcaster.Close()
	})
	return &runningHostPair{
		firstHost:     firstHost,
		secondHost:    secondHost,
		firstUpdates:  firstUpdates,
		secondUpdates: secondUpdates,
	}
}

func TestHostsShareReportsExpireAndRecover(t *testing.T) {
	liveService := newTestService(t)
	synctest.Test(t, func(t *testing.T) {
		reportAt := time.Now()
		store := &memoryStore{}
		initialBroadcaster := NewBroadcaster(liveService)
		defer initialBroadcaster.Close()
		initialHost := NewHost(store, liveService, initialBroadcaster, time.Now)
		requireAcceptedReport(t, initialHost, testHomeReport(reportAt, 19.26, 308), "last home report")
		hosts := newRunningHostPair(t, store, liveService)
		firstInitialMessage := latestMessage(hosts.firstUpdates)
		secondInitialMessage := latestMessage(hosts.secondUpdates)
		hasInitialReportParts := firstInitialMessage.Vehicles.IsPresent() && firstInitialMessage.CarParks.IsPresent() && secondInitialMessage.Vehicles.IsPresent() && secondInitialMessage.CarParks.IsPresent()
		if !sameLiveParts(firstInitialMessage, secondInitialMessage) || !hasInitialReportParts {
			t.Fatalf("initial host messages = (%+v, %+v), want matching vehicles and car parks", firstInitialMessage, secondInitialMessage)
		}

		time.Sleep(time.Second)
		synctest.Wait()
		select {
		case message := <-hosts.secondUpdates:
			t.Fatalf("unchanged store version was published: %+v", message)
		default:
		}

		updatedFreeSpots := 307
		requireAcceptedReport(t, hosts.firstHost, testHomeReport(time.Now(), 19.2601, updatedFreeSpots), "updated home report")
		synctest.Wait()
		firstUpdatedMessage := latestMessage(hosts.firstUpdates)
		secondUpdatedMessage := latestMessage(hosts.secondUpdates)
		updatedCarParks, hasCarParks := secondUpdatedMessage.CarParks.Get()
		hasUpdatedFreeSpots := hasCarParks && updatedCarParks.CarParks[5].FreeSpots == updatedFreeSpots
		if !sameLiveParts(firstUpdatedMessage, secondUpdatedMessage) || !hasUpdatedFreeSpots {
			t.Fatalf("messages after remote home report = (%+v, %+v), want equal messages with %d free spots", firstUpdatedMessage, secondUpdatedMessage, updatedFreeSpots)
		}

		requireReportsExpire(t, hosts)
		requireHomeReportRecovery(t, hosts)
	})
}

func testHomeReport(checkedAt time.Time, longitude float64, freeSpots int) modelLive.Report {
	return modelLive.Report{
		Vehicles: mo.Some(modelLive.VehicleReport{
			CheckedAt: checkedAt,
			Rows:      []modelLive.UpstreamVehicle{{Route: "6A", Longitude: longitude, Latitude: 42.44}},
		}),
		CarParks: mo.Some(carpark.Report{
			UpdatedAt: checkedAt,
			CarParks:  []carpark.CarPark{{ID: 5, FreeSpots: mo.Some(freeSpots)}},
		}),
	}
}

func requireReportsExpire(t *testing.T, hosts *runningHostPair) {
	t.Helper()
	time.Sleep(61 * time.Second)
	synctest.Wait()
	var firstExpiredMessage modelLive.Snapshot
	select {
	case firstExpiredMessage = <-hosts.firstUpdates:
	default:
		t.Fatal("first host did not publish an expiry message")
	}
	var secondExpiredMessage modelLive.Snapshot
	select {
	case secondExpiredMessage = <-hosts.secondUpdates:
	default:
		t.Fatal("second host did not publish an expiry message")
	}
	hasExpiredLiveParts := firstExpiredMessage.Vehicles.IsPresent() || firstExpiredMessage.CarParks.IsPresent() || secondExpiredMessage.Vehicles.IsPresent() || secondExpiredMessage.CarParks.IsPresent()
	if hasExpiredLiveParts {
		t.Fatalf("messages after 61 seconds = (%+v, %+v), want expired vehicle and car park parts", firstExpiredMessage, secondExpiredMessage)
	}
}

func requireHomeReportRecovery(t *testing.T, hosts *runningHostPair) {
	t.Helper()
	recoveredFreeSpots := 307
	requireAcceptedReport(t, hosts.firstHost, testHomeReport(time.Now(), 19.2601, recoveredFreeSpots), "recovery home report")
	synctest.Wait()
	firstRecoveredMessage := latestMessage(hosts.firstUpdates)
	secondRecoveredMessage := latestMessage(hosts.secondUpdates)
	firstCarParks, hasFirstCarParks := firstRecoveredMessage.CarParks.Get()
	secondCarParks, hasSecondCarParks := secondRecoveredMessage.CarParks.Get()
	hasRecoveredVehicleData := firstRecoveredMessage.Vehicles.IsPresent() && secondRecoveredMessage.Vehicles.IsPresent()
	hasRecoveredCarParkData := hasFirstCarParks && hasSecondCarParks && firstCarParks.CarParks[5].FreeSpots == recoveredFreeSpots && secondCarParks.CarParks[5].FreeSpots == recoveredFreeSpots
	if !hasRecoveredVehicleData || !hasRecoveredCarParkData {
		t.Fatalf("messages after recovery report = (%+v, %+v), want vehicles and 307 free spots", firstRecoveredMessage, secondRecoveredMessage)
	}
}

func TestHostReceivesAnotherInstanceSaveBeforeFallbackAndRecoversLostNotification(t *testing.T) {
	liveService := newTestService(t)
	synctest.Test(t, func(t *testing.T) {
		store := &memoryStore{}
		hosts := newRunningHostPair(t, store, liveService)
		_ = latestMessage(hosts.firstUpdates)
		_ = latestMessage(hosts.secondUpdates)

		savedState := saveRemoteReportInStore(t, store, liveService, modelLive.State{}, time.Now(), 19.26, 305)
		time.Sleep(100 * time.Millisecond)
		synctest.Wait()
		requireViewerFreeSpots(t, hosts.secondUpdates, 305, "before 15s fallback")
		_ = latestMessage(hosts.firstUpdates)

		store.setSuppressNotifications(true)
		_ = saveRemoteReportInStore(t, store, liveService, savedState, time.Now().Add(time.Second), 19.2602, 304)
		time.Sleep(14 * time.Second)
		synctest.Wait()
		select {
		case prematureMessage := <-hosts.secondUpdates:
			t.Fatalf("viewer received message before 15s fallback without channel notification: %+v", prematureMessage)
		default:
		}

		time.Sleep(time.Second)
		synctest.Wait()
		requireViewerFreeSpots(t, hosts.secondUpdates, 304, "after 15s fallback")
	})
}

func saveRemoteReportInStore(
	t *testing.T,
	store *memoryStore,
	liveService *Service,
	previous modelLive.State,
	checkedAt time.Time,
	longitude float64,
	freeSpots int,
) modelLive.State {
	t.Helper()
	nextState, err := liveService.ApplyReport(previous, testHomeReport(checkedAt, longitude, freeSpots), checkedAt)
	if err != nil {
		t.Fatalf("apply remote report: %v", err)
	}
	if _, err := store.Update(context.Background(), func(modelLive.State) modelLive.State {
		return nextState
	}); err != nil {
		t.Fatalf("save remote report in store: %v", err)
	}
	return nextState
}

func requireViewerFreeSpots(t *testing.T, updates <-chan modelLive.Snapshot, wantFreeSpots int, stage string) {
	t.Helper()
	select {
	case viewerMessage := <-updates:
		carParks, hasCarParks := viewerMessage.CarParks.Get()
		if !viewerMessage.Vehicles.IsPresent() || !hasCarParks || carParks.CarParks[5].FreeSpots != wantFreeSpots {
			t.Fatalf("viewer message %s = %+v, want vehicles and %d free spots", stage, viewerMessage, wantFreeSpots)
		}
	default:
		t.Fatalf("viewer did not receive save %s", stage)
	}
}

func TestHostKeepsLastStateWhileStoreFailsAndRecovers(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		now := time.Now()
		liveService := newTestService(t)
		state, err := liveService.ApplyReport(modelLive.State{}, testHomeReport(now, 19.26, 308), now)
		if err != nil {
			t.Fatalf("apply initial report: %v", err)
		}
		store := &memoryStore{saved: modelLive.Saved{Version: 1, State: state}}
		broadcaster := NewBroadcaster(liveService)
		defer broadcaster.Close()
		logs := make(chan string, 10)
		host := NewHost(store, liveService, broadcaster, time.Now)
		host.logf = func(format string, arguments ...any) {
			logs <- fmt.Sprintf(format, arguments...)
		}
		ctx, cancel := context.WithCancel(context.Background())
		finished := make(chan struct{})
		go func() {
			host.Run(ctx)
			close(finished)
		}()
		defer func() {
			cancel()
			<-finished
		}()
		synctest.Wait()
		updates, cancelUpdates := broadcaster.Subscribe()
		defer cancelUpdates()
		if message := <-updates; !message.Vehicles.IsPresent() || !message.CarParks.IsPresent() {
			t.Fatalf("initial message = %+v, want vehicles and car parks", message)
		}

		store.setErrors(errors.New("store offline"), nil)
		time.Sleep(hostRefreshInterval)
		synctest.Wait()
		if line := <-logs; !strings.Contains(line, "live state: load failed") {
			t.Fatalf("failure log = %q", line)
		}
		retainedUpdates, cancelRetainedUpdates := broadcaster.Subscribe()
		defer cancelRetainedUpdates()
		if message := <-retainedUpdates; !message.Vehicles.IsPresent() || !message.CarParks.IsPresent() {
			t.Fatalf("message while store is offline = %+v, want retained vehicles and car parks", message)
		}
		time.Sleep(61 * time.Second)
		synctest.Wait()
		message := latestMessage(retainedUpdates)
		if message.Vehicles.IsPresent() || message.CarParks.IsPresent() {
			t.Fatalf("message while store is offline = %+v, want expired parts", message)
		}
		for len(logs) > 0 {
			<-logs
		}
		store.setErrors(nil, nil)
		time.Sleep(hostRefreshInterval)
		synctest.Wait()
		if line := <-logs; !strings.Contains(line, "live state: load recovered") {
			t.Fatalf("recovery log = %q", line)
		}
	})
}

func TestHostSeparatesLoadAndUpdateFailureReporting(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		store := &memoryStore{updateErr: errors.New("store is read-only")}
		liveService := newTestService(t)
		broadcaster := NewBroadcaster(liveService)
		defer broadcaster.Close()
		logs := make(chan string, 256)
		host := NewHost(store, liveService, broadcaster, time.Now)
		host.logf = func(format string, arguments ...any) {
			logs <- fmt.Sprintf(format, arguments...)
		}
		ctx, cancel := context.WithCancel(context.Background())
		finished := make(chan struct{})
		go func() {
			host.Run(ctx)
			close(finished)
		}()
		defer func() {
			cancel()
			<-finished
		}()

		if err := host.Accept(context.Background(), modelLive.Report{}); err == nil {
			t.Fatal("accept report with read-only store succeeded")
		}
		synctest.Wait()
		time.Sleep(59 * time.Second)
		synctest.Wait()
		const wantLoadsInFiftyNineSeconds = 4
		if got := store.loadCalls.Load(); got != wantLoadsInFiftyNineSeconds {
			t.Fatalf("good loads during failure = %d, want %d", got, wantLoadsInFiftyNineSeconds)
		}
		failureLines, recoveryLines := 0, 0
		for len(logs) > 0 {
			line := <-logs
			if strings.Contains(line, "live state: update failed") {
				failureLines++
			}
			if strings.Contains(line, "live state: update recovered") {
				recoveryLines++
			}
		}
		if failureLines != 1 || recoveryLines != 0 {
			t.Errorf("failure/recovery log counts = %d/%d, want 1/0", failureLines, recoveryLines)
		}
	})
}

type memoryStore struct {
	mutex                 sync.Mutex
	saved                 modelLive.Saved
	loadErr               error
	updateErr             error
	suppressNotifications bool
	subscribers           map[uint64]chan int64
	nextSubscriberID      uint64
	loadCalls             atomic.Int32
	updateCalls           atomic.Int32
}

func (store *memoryStore) Load(ctx context.Context) (modelLive.Saved, error) {
	if err := ctx.Err(); err != nil {
		return modelLive.Saved{}, err
	}
	store.loadCalls.Add(1)
	store.mutex.Lock()
	defer store.mutex.Unlock()
	return store.saved, store.loadErr
}

func (store *memoryStore) Update(ctx context.Context, change func(modelLive.State) modelLive.State) (modelLive.Saved, error) {
	if err := ctx.Err(); err != nil {
		return modelLive.Saved{}, err
	}
	store.updateCalls.Add(1)
	store.mutex.Lock()
	defer store.mutex.Unlock()
	if store.updateErr != nil {
		return store.saved, store.updateErr
	}
	store.saved = modelLive.Saved{Version: store.saved.Version + 1, State: change(store.saved.State)}
	if !store.suppressNotifications {
		for _, versions := range store.subscribers {
			select {
			case versions <- store.saved.Version:
			default:
			}
		}
	}
	return store.saved, nil
}

func (store *memoryStore) SavedVersions(ctx context.Context) <-chan int64 {
	versions := make(chan int64, 1)
	if ctx.Err() != nil {
		close(versions)
		return versions
	}
	subscriberID := store.addSubscriber(versions)
	go func() {
		<-ctx.Done()
		store.removeSubscriber(subscriberID)
	}()
	return versions
}

func (store *memoryStore) addSubscriber(versions chan int64) uint64 {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	if store.subscribers == nil {
		store.subscribers = make(map[uint64]chan int64)
	}
	store.nextSubscriberID++
	subscriberID := store.nextSubscriberID
	store.subscribers[subscriberID] = versions
	return subscriberID
}

func (store *memoryStore) removeSubscriber(subscriberID uint64) {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	versions, exists := store.subscribers[subscriberID]
	if !exists {
		return
	}
	delete(store.subscribers, subscriberID)
	close(versions)
}

func (store *memoryStore) setSuppressNotifications(suppress bool) {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	store.suppressNotifications = suppress
}

func (store *memoryStore) setErrors(loadErr, updateErr error) {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	store.loadErr = loadErr
	store.updateErr = updateErr
}

func requireAcceptedReport(t *testing.T, host *Host, report modelLive.Report, description string) {
	t.Helper()
	if err := host.Accept(context.Background(), report); err != nil {
		t.Fatalf("accept %s: %v", description, err)
	}
}

func latestMessage(updates <-chan modelLive.Snapshot) modelLive.Snapshot {
	var latest modelLive.Snapshot
	for {
		select {
		case latest = <-updates:
		default:
			return latest
		}
	}
}

func sameLiveParts(firstMessage, secondMessage modelLive.Snapshot) bool {
	vehiclesMatch := reflect.DeepEqual(firstMessage.Vehicles, secondMessage.Vehicles)
	carParksMatch := reflect.DeepEqual(firstMessage.CarParks, secondMessage.CarParks)
	return vehiclesMatch && carParksMatch
}
