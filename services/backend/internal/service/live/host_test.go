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

	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
)

func TestHostsShareReports(t *testing.T) {
	network := loadNetwork(t)
	synctest.Test(t, func(t *testing.T) {
		hosts := newSharedHosts(t, network)
		defer hosts.Close()
		requireInitialReportsShared(t, hosts)
		requireRemoteHomeReportShared(t, hosts)
	})
}

func TestHostRejectsVehicleReportsOutsideServiceClock(t *testing.T) {
	network := loadNetwork(t)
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
			broadcaster := NewBroadcaster()
			defer broadcaster.Close()
			host := NewHost(store, network, broadcaster, func() time.Time { return now })

			err := host.Accept(context.Background(), busReport(now.Add(testCase.delta), vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44}))
			if !errors.Is(err, ErrReportTimeMismatch) {
				t.Fatalf("accept report error = %v, want %v", err, ErrReportTimeMismatch)
			}
			if got := store.updateCalls.Load(); got != 0 {
				t.Errorf("store updates = %d, want none", got)
			}
		})
	}

	store := &memoryStore{}
	broadcaster := NewBroadcaster()
	defer broadcaster.Close()
	host := NewHost(store, network, broadcaster, func() time.Time { return now })
	if err := host.Accept(context.Background(), busReport(now.Add(-29*time.Second), vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44})); err != nil {
		t.Fatalf("accept report 29 seconds behind: %v", err)
	}
	if got := store.updateCalls.Load(); got != 1 {
		t.Errorf("store updates for accepted report = %d, want 1", got)
	}
}

type sharedHosts struct {
	firstHost           *Host
	secondHost          *Host
	firstBroadcaster    *Broadcaster
	secondBroadcaster   *Broadcaster
	firstUpdates        <-chan Message
	secondUpdates       <-chan Message
	cancelFirstUpdates  func()
	cancelSecondUpdates func()
	cancel              context.CancelFunc
	firstFinished       chan struct{}
	secondFinished      chan struct{}
}

func newSharedHosts(t *testing.T, network *routes.Network) *sharedHosts {
	hosts := &sharedHosts{
		firstBroadcaster:  NewBroadcaster(),
		secondBroadcaster: NewBroadcaster(),
	}
	store := &memoryStore{}
	hosts.firstHost = NewHost(store, network, hosts.firstBroadcaster, time.Now)
	hosts.secondHost = NewHost(store, network, hosts.secondBroadcaster, time.Now)
	freeSpots := 308
	homeReport := Report{
		Vehicles: &VehicleReport{CheckedAt: time.Now(), Rows: []vehicles.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}}},
		CarParks: &carparks.Report{UpdatedAt: time.Now(), CarParks: []carparks.CarPark{{ID: 5, FreeSpots: &freeSpots}}},
	}
	requireAcceptedReport(t, hosts.firstHost, homeReport, "home report")

	ctx, cancel := context.WithCancel(context.Background())
	hosts.cancel = cancel
	hosts.firstFinished = make(chan struct{})
	hosts.secondFinished = make(chan struct{})
	go func() {
		hosts.firstHost.Run(ctx)
		close(hosts.firstFinished)
	}()
	go func() {
		hosts.secondHost.Run(ctx)
		close(hosts.secondFinished)
	}()
	synctest.Wait()
	hosts.firstUpdates, hosts.cancelFirstUpdates = hosts.firstBroadcaster.Subscribe()
	hosts.secondUpdates, hosts.cancelSecondUpdates = hosts.secondBroadcaster.Subscribe()
	return hosts
}

func (hosts *sharedHosts) Close() {
	hosts.cancel()
	<-hosts.firstFinished
	<-hosts.secondFinished
	hosts.cancelFirstUpdates()
	hosts.cancelSecondUpdates()
	hosts.firstBroadcaster.Close()
	hosts.secondBroadcaster.Close()
}

func requireInitialReportsShared(t *testing.T, hosts *sharedHosts) {
	t.Helper()
	firstMessage := <-hosts.firstUpdates
	secondMessage := <-hosts.secondUpdates
	isShared := sameLiveParts(firstMessage, secondMessage) && firstMessage.Vehicles != nil && firstMessage.CarParks != nil
	if !isShared {
		t.Fatalf("initial host messages = (%+v, %+v), want matching vehicles and car parks", firstMessage, secondMessage)
	}
}

func requireRemoteHomeReportShared(t *testing.T, hosts *sharedHosts) {
	t.Helper()
	time.Sleep(time.Second)
	synctest.Wait()
	select {
	case message := <-hosts.secondUpdates:
		t.Fatalf("unchanged store version was published: %+v", message)
	default:
	}
	updatedFreeSpots := 307
	updatedHomeReport := Report{
		Vehicles: &VehicleReport{CheckedAt: time.Now(), Rows: []vehicles.UpstreamVehicle{{Route: "6A", Longitude: 19.2601, Latitude: 42.44}}},
		CarParks: &carparks.Report{UpdatedAt: time.Now(), CarParks: []carparks.CarPark{{ID: 5, FreeSpots: &updatedFreeSpots}}},
	}
	requireAcceptedReport(t, hosts.firstHost, updatedHomeReport, "updated home report")
	time.Sleep(time.Second)
	synctest.Wait()
	firstMessage := latestMessage(hosts.firstUpdates)
	secondMessage := latestMessage(hosts.secondUpdates)
	hasUpdatedFreeSpots := secondMessage.CarParks != nil && len(secondMessage.CarParks.FreeSpots) == 1 && secondMessage.CarParks.FreeSpots[0].FreeSpots == 307
	if !sameLiveParts(firstMessage, secondMessage) || !hasUpdatedFreeSpots {
		t.Fatalf("messages after remote home report = (%+v, %+v), want equal messages with 307 free spots", firstMessage, secondMessage)
	}
}

func TestNewHostContinuesStoredVehicleIDsAndDirections(t *testing.T) {
	network := loadNetwork(t)
	store := &memoryStore{}
	now := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	firstBroadcaster := NewBroadcaster()
	defer firstBroadcaster.Close()
	firstHost := NewHost(store, network, firstBroadcaster, func() time.Time { return now })

	firstReport := busReport(now, vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44})
	if err := firstHost.Accept(context.Background(), firstReport); err != nil {
		t.Fatalf("accept first vehicle report: %v", err)
	}
	now = now.Add(13 * time.Second)
	secondReport := busReport(now, vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.2603, Latitude: 42.44})
	if err := firstHost.Accept(context.Background(), secondReport); err != nil {
		t.Fatalf("accept second vehicle report: %v", err)
	}

	secondBroadcaster := NewBroadcaster()
	defer secondBroadcaster.Close()
	secondHost := NewHost(store, network, secondBroadcaster, func() time.Time { return now })
	now = now.Add(13 * time.Second)
	thirdReport := busReport(now, vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.2604, Latitude: 42.44})
	if err := secondHost.Accept(context.Background(), thirdReport); err != nil {
		t.Fatalf("accept vehicle report after restart: %v", err)
	}

	message := store.saved.State.Message(now)
	if message.Vehicles == nil || len(message.Vehicles.Items) != 1 || len(message.Vehicles.Items[0].Positions) == 0 {
		t.Fatalf("vehicles after restart = %v, want one", message.Vehicles)
	}
	vehicle := message.Vehicles.Items[0]
	if vehicle.ID != "1" {
		t.Errorf("vehicle ID after restart = %q, want stable ID 1", vehicle.ID)
	}
	lastPosition := vehicle.Positions[len(vehicle.Positions)-1]
	if lastPosition[2] != 90.0 {
		t.Errorf("vehicle direction after restart = %v, want 90 degrees", lastPosition[2])
	}
}

// runningHostPair owns two host lifecycles and their independent viewer streams.
type runningHostPair struct {
	firstHost     *Host
	secondHost    *Host
	firstUpdates  <-chan Message
	secondUpdates <-chan Message
}

// newRunningHostPair starts two hosts against one store and closes their resources with the test.
func newRunningHostPair(t *testing.T, store Store, network *routes.Network) *runningHostPair {
	t.Helper()
	firstBroadcaster := NewBroadcaster()
	secondBroadcaster := NewBroadcaster()
	firstUpdates, cancelFirstUpdates := firstBroadcaster.Subscribe()
	secondUpdates, cancelSecondUpdates := secondBroadcaster.Subscribe()
	firstHost := NewHost(store, network, firstBroadcaster, time.Now)
	secondHost := NewHost(store, network, secondBroadcaster, time.Now)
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

func TestHostsExpireReportsAndShareRecovery(t *testing.T) {
	network := loadNetwork(t)
	synctest.Test(t, func(t *testing.T) {
		reportAt := time.Now()
		store := &memoryStore{}
		initialBroadcaster := NewBroadcaster()
		defer initialBroadcaster.Close()
		initialHost := NewHost(store, network, initialBroadcaster, time.Now)
		requireAcceptedReport(t, initialHost, testHomeReport(reportAt, 19.26, 308), "last home report")
		hosts := newRunningHostPair(t, store, network)
		firstInitialMessage := latestMessage(hosts.firstUpdates)
		secondInitialMessage := latestMessage(hosts.secondUpdates)
		if firstInitialMessage.Vehicles == nil || firstInitialMessage.CarParks == nil || secondInitialMessage.Vehicles == nil || secondInitialMessage.CarParks == nil {
			t.Fatalf("initial host messages = (%+v, %+v), want vehicles and car parks", firstInitialMessage, secondInitialMessage)
		}

		requireReportsExpire(t, hosts)
		requireHomeReportRecovery(t, hosts)
	})
}

func testHomeReport(checkedAt time.Time, longitude float64, freeSpots int) Report {
	return Report{
		Vehicles: &VehicleReport{
			CheckedAt: checkedAt,
			Rows:      []vehicles.UpstreamVehicle{{Route: "6A", Longitude: longitude, Latitude: 42.44}},
		},
		CarParks: &carparks.Report{
			UpdatedAt: checkedAt,
			CarParks:  []carparks.CarPark{{ID: 5, FreeSpots: &freeSpots}},
		},
	}
}

func requireReportsExpire(t *testing.T, hosts *runningHostPair) {
	t.Helper()
	time.Sleep(61 * time.Second)
	synctest.Wait()
	var firstExpiredMessage Message
	select {
	case firstExpiredMessage = <-hosts.firstUpdates:
	default:
		t.Fatal("first host did not publish an expiry message")
	}
	var secondExpiredMessage Message
	select {
	case secondExpiredMessage = <-hosts.secondUpdates:
	default:
		t.Fatal("second host did not publish an expiry message")
	}
	if firstExpiredMessage.Vehicles != nil || firstExpiredMessage.CarParks != nil || secondExpiredMessage.Vehicles != nil || secondExpiredMessage.CarParks != nil {
		t.Fatalf("messages after 61 seconds = (%+v, %+v), want expired vehicle and car park parts", firstExpiredMessage, secondExpiredMessage)
	}
}

func requireHomeReportRecovery(t *testing.T, hosts *runningHostPair) {
	t.Helper()
	recoveredFreeSpots := 307
	requireAcceptedReport(t, hosts.firstHost, testHomeReport(time.Now(), 19.2601, recoveredFreeSpots), "recovery home report")
	time.Sleep(time.Second)
	synctest.Wait()
	firstRecoveredMessage := latestMessage(hosts.firstUpdates)
	secondRecoveredMessage := latestMessage(hosts.secondUpdates)
	hasRecoveredVehicleData := firstRecoveredMessage.Vehicles != nil && secondRecoveredMessage.Vehicles != nil
	hasRecoveredCarParkData := firstRecoveredMessage.CarParks != nil && secondRecoveredMessage.CarParks != nil && len(secondRecoveredMessage.CarParks.FreeSpots) == 1 && secondRecoveredMessage.CarParks.FreeSpots[0].FreeSpots == recoveredFreeSpots
	if !hasRecoveredVehicleData || !hasRecoveredCarParkData {
		t.Fatalf("messages after recovery report = (%+v, %+v), want vehicles and 307 free spots", firstRecoveredMessage, secondRecoveredMessage)
	}
}

func TestHostKeepsLastStateWhileStoreFailsAndRecovers(t *testing.T) {
	network := loadNetwork(t)
	synctest.Test(t, func(t *testing.T) {
		now := time.Now()
		freeSpots := 308
		state := Apply(State{}, network, Report{
			Vehicles: &VehicleReport{CheckedAt: now, Rows: []vehicles.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}}},
			CarParks: &carparks.Report{UpdatedAt: now, CarParks: []carparks.CarPark{{ID: 5, FreeSpots: &freeSpots}}},
		}, now)
		store := &memoryStore{saved: Saved{Version: 1, State: state}}
		broadcaster := NewBroadcaster()
		defer broadcaster.Close()
		logs := make(chan string, 10)
		host := NewHost(store, network, broadcaster, time.Now)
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
		if message := <-updates; message.Vehicles == nil || message.CarParks == nil {
			t.Fatalf("initial message = %+v, want vehicles and car parks", message)
		}

		store.setErrors(errors.New("store offline"), nil)
		time.Sleep(time.Second)
		synctest.Wait()
		if line := <-logs; !strings.Contains(line, "live state: store failed") {
			t.Fatalf("failure log = %q", line)
		}
		retainedUpdates, cancelRetainedUpdates := broadcaster.Subscribe()
		defer cancelRetainedUpdates()
		if message := <-retainedUpdates; message.Vehicles == nil || message.CarParks == nil {
			t.Fatalf("message while store is offline = %+v, want retained vehicles and car parks", message)
		}
		time.Sleep(61 * time.Second)
		synctest.Wait()
		message := latestMessage(retainedUpdates)
		if message.Vehicles != nil || message.CarParks != nil {
			t.Fatalf("message while store is offline = %+v, want expired parts", message)
		}
		for len(logs) > 0 {
			<-logs
		}
		store.setErrors(nil, nil)
		time.Sleep(time.Second)
		synctest.Wait()
		if line := <-logs; !strings.Contains(line, "live state: store recovered") {
			t.Fatalf("recovery log = %q", line)
		}
	})
}

func TestHostSeparatesLoadAndUpdateFailureReporting(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		store := &memoryStore{updateErr: errors.New("store is read-only")}
		broadcaster := NewBroadcaster()
		defer broadcaster.Close()
		logs := make(chan string, 256)
		host := NewHost(store, nil, broadcaster, time.Now)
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

		if err := host.Accept(context.Background(), Report{}); err == nil {
			t.Fatal("accept report with read-only store succeeded")
		}
		synctest.Wait()
		time.Sleep(59 * time.Second)
		synctest.Wait()
		if got := store.loadCalls.Load(); got < 60 {
			t.Fatalf("good loads during failure = %d, want at least 60", got)
		}
		failureLines, recoveryLines := 0, 0
		for len(logs) > 0 {
			line := <-logs
			if strings.Contains(line, "live state: store failed") {
				failureLines++
			}
			if strings.Contains(line, "live state: store recovered") {
				recoveryLines++
			}
		}
		if failureLines != 1 || recoveryLines != 0 {
			t.Errorf("failure/recovery log counts = %d/%d, want 1/0", failureLines, recoveryLines)
		}
	})
}

type memoryStore struct {
	mutex       sync.Mutex
	saved       Saved
	loadErr     error
	updateErr   error
	loadCalls   atomic.Int32
	updateCalls atomic.Int32
}

func (store *memoryStore) Load(ctx context.Context) (Saved, error) {
	if err := ctx.Err(); err != nil {
		return Saved{}, err
	}
	store.loadCalls.Add(1)
	store.mutex.Lock()
	defer store.mutex.Unlock()
	return store.saved, store.loadErr
}

func (store *memoryStore) Update(ctx context.Context, change func(State) State) (Saved, error) {
	if err := ctx.Err(); err != nil {
		return Saved{}, err
	}
	store.updateCalls.Add(1)
	store.mutex.Lock()
	defer store.mutex.Unlock()
	if store.updateErr != nil {
		return store.saved, store.updateErr
	}
	store.saved = Saved{Version: store.saved.Version + 1, State: change(store.saved.State)}
	return store.saved, nil
}

func (store *memoryStore) setErrors(loadErr, updateErr error) {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	store.loadErr = loadErr
	store.updateErr = updateErr
}

func requireAcceptedReport(t *testing.T, host *Host, report Report, description string) {
	t.Helper()
	if err := host.Accept(context.Background(), report); err != nil {
		t.Fatalf("accept %s: %v", description, err)
	}
}

func latestMessage(updates <-chan Message) Message {
	var latest Message
	for {
		select {
		case latest = <-updates:
		default:
			return latest
		}
	}
}

func sameLiveParts(firstMessage, secondMessage Message) bool {
	vehiclesMatch := reflect.DeepEqual(firstMessage.Vehicles, secondMessage.Vehicles)
	carParksMatch := reflect.DeepEqual(firstMessage.CarParks, secondMessage.CarParks)
	return vehiclesMatch && carParksMatch
}
