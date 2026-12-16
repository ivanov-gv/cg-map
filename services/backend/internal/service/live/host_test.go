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

func TestHostsShareReportsAndCoordinateChecks(t *testing.T) {
	network := loadNetwork(t)
	synctest.Test(t, func(t *testing.T) {
		hosts := newSharedHosts(t, network)
		defer hosts.Close()
		requireInitialReportsShared(t, hosts)
		requireRemoteHomeReportShared(t, hosts)
		requireOwnCheckStartsAfterSilence(t, hosts)
		requireOwnCheckInterval(t, hosts)
		requireHomeReportsStopOwnChecks(t, hosts)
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
			host := NewHost(store, hostCheckerFunc(func(context.Context) Report { return Report{} }), network, broadcaster, func() time.Time { return now })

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
	host := NewHost(store, hostCheckerFunc(func(context.Context) Report { return Report{} }), network, broadcaster, func() time.Time { return now })
	if err := host.Accept(context.Background(), busReport(now.Add(-29*time.Second), vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44})); err != nil {
		t.Fatalf("accept report 29 seconds behind: %v", err)
	}
	if got := store.updateCalls.Load(); got != 1 {
		t.Errorf("store updates for accepted report = %d, want 1", got)
	}
}

func TestWrongClockReportsDoNotDelayOwnChecks(t *testing.T) {
	network := loadNetwork(t)
	synctest.Test(t, func(t *testing.T) {
		now := time.Now()
		store := &memoryStore{}
		var checkCalls atomic.Int32
		broadcaster := NewBroadcaster()
		defer broadcaster.Close()
		host := NewHost(store, hostCheckerFunc(func(context.Context) Report {
			checkCalls.Add(1)
			return Report{}
		}), network, broadcaster, func() time.Time { return now })
		if err := host.Accept(context.Background(), busReport(now, vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44})); err != nil {
			t.Fatalf("accept initial home report: %v", err)
		}

		for _, interval := range []time.Duration{13 * time.Second, 13 * time.Second, 4 * time.Second, time.Second} {
			time.Sleep(interval)
			now = now.Add(interval)
			if interval == 13*time.Second {
				err := host.Accept(context.Background(), busReport(now.Add(-31*time.Second), vehicles.UpstreamVehicle{Route: "6A", Longitude: 19.26, Latitude: 42.44}))
				if !errors.Is(err, ErrReportTimeMismatch) {
					t.Fatalf("accept wrong-clock report = %v, want %v", err, ErrReportTimeMismatch)
				}
			}
			host.refresh(context.Background())
			synctest.Wait()
			if now.Sub(store.saved.LastHomeReportAt) <= homeSilenceLimit && checkCalls.Load() != 0 {
				t.Fatalf("own checks before 30 seconds of silence = %d, want 0", checkCalls.Load())
			}
		}

		if got := checkCalls.Load(); got != 1 {
			t.Errorf("own checks after 31 seconds of silence = %d, want 1", got)
		}
	})
}

type sharedHosts struct {
	homeReport          Report
	checkCalls          atomic.Int32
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
	checker := hostCheckerFunc(func(context.Context) Report {
		hosts.checkCalls.Add(1)
		return Report{}
	})
	hosts.firstHost = NewHost(store, checker, network, hosts.firstBroadcaster, time.Now)
	hosts.secondHost = NewHost(store, checker, network, hosts.secondBroadcaster, time.Now)
	freeSpots := 308
	hosts.homeReport = Report{
		Vehicles: &VehicleReport{CheckedAt: time.Now(), Rows: []vehicles.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}}},
		CarParks: &carparks.Report{UpdatedAt: time.Now(), CarParks: []carparks.CarPark{{ID: 5, FreeSpots: &freeSpots}}},
	}
	requireAcceptedReport(t, hosts.firstHost, hosts.homeReport, "home report")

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
	hosts.homeReport = updatedHomeReport
}

func requireOwnCheckStartsAfterSilence(t *testing.T, hosts *sharedHosts) {
	t.Helper()
	time.Sleep(29 * time.Second)
	synctest.Wait()
	requireCheckCount(t, &hosts.checkCalls, 0, "at 30 seconds of silence")
	time.Sleep(time.Second)
	synctest.Wait()
	requireCheckCount(t, &hosts.checkCalls, 1, "after 31 seconds of silence")
	time.Sleep(time.Second)
	synctest.Wait()
	firstMessage := latestMessage(hosts.firstUpdates)
	secondMessage := latestMessage(hosts.secondUpdates)
	if !sameLiveParts(firstMessage, secondMessage) {
		t.Fatalf("host messages after remote check = (%+v, %+v), want equal", firstMessage, secondMessage)
	}
}

func requireOwnCheckInterval(t *testing.T, hosts *sharedHosts) {
	t.Helper()
	time.Sleep(11 * time.Second)
	synctest.Wait()
	requireCheckCount(t, &hosts.checkCalls, 1, "12 seconds after claim")
	time.Sleep(time.Second)
	synctest.Wait()
	requireCheckCount(t, &hosts.checkCalls, 2, "13 seconds after claim")
}

func requireHomeReportsStopOwnChecks(t *testing.T, hosts *sharedHosts) {
	t.Helper()
	homeReport := hosts.homeReport
	homeReport.Vehicles.CheckedAt = time.Now()
	homeReport.CarParks.UpdatedAt = time.Now()
	requireAcceptedReport(t, hosts.firstHost, homeReport, "returning home report")
	time.Sleep(30 * time.Second)
	synctest.Wait()
	requireCheckCount(t, &hosts.checkCalls, 2, "while home reports are recent")
	time.Sleep(time.Second)
	synctest.Wait()
	requireCheckCount(t, &hosts.checkCalls, 3, "after home silence exceeds 30 seconds")
}

func TestNewHostContinuesStoredVehicleIDsAndDirections(t *testing.T) {
	network := loadNetwork(t)
	store := &memoryStore{}
	now := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	firstBroadcaster := NewBroadcaster()
	defer firstBroadcaster.Close()
	checker := hostCheckerFunc(func(context.Context) Report { return Report{} })
	firstHost := NewHost(store, checker, network, firstBroadcaster, func() time.Time { return now })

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
	secondHost := NewHost(store, hostCheckerFunc(func(context.Context) Report { return Report{} }), network, secondBroadcaster, func() time.Time { return now })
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
func newRunningHostPair(t *testing.T, store Store, checker reportChecker, network *routes.Network) *runningHostPair {
	t.Helper()
	firstBroadcaster := NewBroadcaster()
	secondBroadcaster := NewBroadcaster()
	firstUpdates, cancelFirstUpdates := firstBroadcaster.Subscribe()
	secondUpdates, cancelSecondUpdates := secondBroadcaster.Subscribe()
	firstHost := NewHost(store, checker, network, firstBroadcaster, time.Now)
	secondHost := NewHost(store, checker, network, secondBroadcaster, time.Now)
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

func TestHostsPublishOwnCheckReportToEveryViewer(t *testing.T) {
	network := loadNetwork(t)
	synctest.Test(t, func(t *testing.T) {
		now := time.Now()
		freeSpots := 308
		report := Report{
			Vehicles: &VehicleReport{
				CheckedAt: now,
				Rows:      []vehicles.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
			},
			CarParks: &carparks.Report{
				UpdatedAt: now,
				CarParks:  []carparks.CarPark{{ID: 5, FreeSpots: &freeSpots}},
			},
		}
		store := &memoryStore{saved: Saved{LastHomeReportAt: now.Add(-31 * time.Second)}}
		var checkCalls atomic.Int32
		checker := hostCheckerFunc(func(context.Context) Report {
			checkCalls.Add(1)
			return report
		})
		hosts := newRunningHostPair(t, store, checker, network)

		time.Sleep(3 * time.Second)
		synctest.Wait()
		requireCheckCount(t, &checkCalls, 1, "for one shared own check")
		firstMessage := latestMessage(hosts.firstUpdates)
		secondMessage := latestMessage(hosts.secondUpdates)
		hasOwnReport := firstMessage.CarParks != nil && len(firstMessage.CarParks.FreeSpots) == 1 && firstMessage.CarParks.FreeSpots[0].FreeSpots == 308
		if !hasOwnReport || !sameLiveParts(firstMessage, secondMessage) {
			t.Fatalf("host messages after own check = (%+v, %+v), want matching reports with 308 free spots", firstMessage, secondMessage)
		}
	})
}

func TestHomeReportWinsOverCheckInProgress(t *testing.T) {
	network := loadNetwork(t)
	synctest.Test(t, func(t *testing.T) {
		now := time.Now()
		store := &memoryStore{saved: Saved{LastHomeReportAt: now.Add(-31 * time.Second)}}
		checkStarted := make(chan struct{}, 1)
		releaseCheck := make(chan struct{})
		checker := hostCheckerFunc(func(context.Context) Report {
			checkStarted <- struct{}{}
			<-releaseCheck
			checkedAt := time.Now()
			freeSpots := 308
			return Report{
				Vehicles: &VehicleReport{
					CheckedAt: checkedAt,
					Rows:      []vehicles.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
				},
				CarParks: &carparks.Report{
					UpdatedAt: checkedAt,
					CarParks:  []carparks.CarPark{{ID: 5, FreeSpots: &freeSpots}},
				},
			}
		})
		hosts := newRunningHostPair(t, store, checker, network)
		time.Sleep(time.Second)
		synctest.Wait()
		select {
		case <-checkStarted:
		case <-time.After(time.Second):
			t.Fatal("own check did not start")
		}

		time.Sleep(time.Second)
		homeFreeSpots := 301
		homeReport := Report{
			Vehicles: &VehicleReport{
				CheckedAt: time.Now(),
				Rows:      []vehicles.UpstreamVehicle{{Route: "6A", Longitude: 19.2601, Latitude: 42.44}},
			},
			CarParks: &carparks.Report{
				UpdatedAt: time.Now(),
				CarParks:  []carparks.CarPark{{ID: 5, FreeSpots: &homeFreeSpots}},
			},
		}
		requireAcceptedReport(t, hosts.secondHost, homeReport, "home report during own check")
		time.Sleep(time.Second)
		close(releaseCheck)
		synctest.Wait()
		time.Sleep(time.Second)
		synctest.Wait()
		firstMessage := latestMessage(hosts.firstUpdates)
		secondMessage := latestMessage(hosts.secondUpdates)
		hasHomeReport := firstMessage.CarParks != nil && len(firstMessage.CarParks.FreeSpots) == 1 && firstMessage.CarParks.FreeSpots[0].FreeSpots == 301
		if !hasHomeReport || !sameLiveParts(firstMessage, secondMessage) {
			t.Fatalf("host messages after home report raced with own check = (%+v, %+v), want matching home reports with 301 free spots", firstMessage, secondMessage)
		}
	})
}

func TestHostClaimsOnlyWhenLoadedOwnCheckIsDue(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		now := time.Now()
		store := &memoryStore{saved: Saved{
			LastHomeReportAt: now.Add(-31 * time.Second),
			LastOwnCheckAt:   now.Add(-time.Second),
		}}
		checkStarted := make(chan struct{}, 1)
		checker := hostCheckerFunc(func(ctx context.Context) Report {
			checkStarted <- struct{}{}
			<-ctx.Done()
			return Report{}
		})
		broadcaster := NewBroadcaster()
		defer broadcaster.Close()
		host := NewHost(store, checker, nil, broadcaster, time.Now)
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
		time.Sleep(time.Second)
		synctest.Wait()
		requireUpdateCount(t, store, 0, "before the loaded check is due")
		time.Sleep(10 * time.Second)
		synctest.Wait()
		requireUpdateCount(t, store, 0, "before the loaded check is due")
		time.Sleep(time.Second)
		synctest.Wait()
		requireUpdateCount(t, store, 1, "when the loaded check becomes due")
		select {
		case <-checkStarted:
		default:
			t.Fatal("due own check did not start")
		}
	})
}

func TestRunWaitsForOwnCheckAfterCancellation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		now := time.Now()
		store := &memoryStore{saved: Saved{LastHomeReportAt: now.Add(-31 * time.Second)}}
		checkStarted := make(chan struct{})
		releaseCheck := make(chan struct{})
		var releaseOnce sync.Once
		release := func() { releaseOnce.Do(func() { close(releaseCheck) }) }
		broadcaster := NewBroadcaster()
		defer broadcaster.Close()
		host := NewHost(store, hostCheckerFunc(func(context.Context) Report {
			close(checkStarted)
			<-releaseCheck
			return Report{}
		}), nil, broadcaster, time.Now)
		ctx, cancel := context.WithCancel(context.Background())
		finished := make(chan struct{})
		go func() {
			host.Run(ctx)
			close(finished)
		}()
		defer func() {
			cancel()
			release()
			<-finished
		}()

		synctest.Wait()
		<-checkStarted
		cancel()
		synctest.Wait()
		select {
		case <-finished:
			t.Fatal("Run returned before its own check finished")
		default:
		}

		release()
		synctest.Wait()
		<-finished
	})
}

func TestHostDoesNotCheckAfterAnotherInstanceClaims(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		now := time.Now()
		store := &memoryStore{
			saved: Saved{LastHomeReportAt: now.Add(-31 * time.Second)},
			beforeChange: func(saved *Saved) {
				saved.LastOwnCheckAt = time.Now()
				saved.Version++
			},
		}
		var checkCalls atomic.Int32
		broadcaster := NewBroadcaster()
		defer broadcaster.Close()
		host := NewHost(store, hostCheckerFunc(func(context.Context) Report {
			checkCalls.Add(1)
			return Report{}
		}), nil, broadcaster, time.Now)
		ctx, cancel := context.WithCancel(context.Background())
		finished := make(chan struct{})
		go func() {
			host.Run(ctx)
			close(finished)
		}()
		time.Sleep(time.Second)
		synctest.Wait()
		if got := checkCalls.Load(); got != 0 {
			t.Errorf("checks after losing atomic claim = %d, want 0", got)
		}
		cancel()
		<-finished
	})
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
		store := &memoryStore{saved: Saved{Version: 1, State: state, LastHomeReportAt: now}}
		broadcaster := NewBroadcaster()
		defer broadcaster.Close()
		logs := make(chan string, 10)
		host := NewHost(store, hostCheckerFunc(func(context.Context) Report { return Report{} }), network, broadcaster, time.Now)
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
		host := NewHost(store, hostCheckerFunc(func(context.Context) Report { return Report{} }), nil, broadcaster, time.Now)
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
	mutex        sync.Mutex
	saved        Saved
	loadErr      error
	updateErr    error
	beforeChange func(*Saved)
	loadCalls    atomic.Int32
	updateCalls  atomic.Int32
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

func (store *memoryStore) Update(ctx context.Context, change func(Saved) (Saved, bool)) (Saved, error) {
	if err := ctx.Err(); err != nil {
		return Saved{}, err
	}
	store.updateCalls.Add(1)
	store.mutex.Lock()
	defer store.mutex.Unlock()
	if store.updateErr != nil {
		return store.saved, store.updateErr
	}
	if store.beforeChange != nil {
		store.beforeChange(&store.saved)
		store.beforeChange = nil
	}
	updated, shouldSave := change(store.saved)
	if shouldSave {
		updated.Version = store.saved.Version + 1
		store.saved = updated
	}
	return store.saved, nil
}

func (store *memoryStore) setErrors(loadErr, updateErr error) {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	store.loadErr = loadErr
	store.updateErr = updateErr
}

type hostCheckerFunc func(context.Context) Report

func (check hostCheckerFunc) Check(ctx context.Context) Report { return check(ctx) }

func requireAcceptedReport(t *testing.T, host *Host, report Report, description string) {
	t.Helper()
	if err := host.Accept(context.Background(), report); err != nil {
		t.Fatalf("accept %s: %v", description, err)
	}
}

func requireCheckCount(t *testing.T, calls *atomic.Int32, want int32, description string) {
	t.Helper()
	if got := calls.Load(); got != want {
		t.Fatalf("checks %s = %d, want %d", description, got, want)
	}
}

func requireUpdateCount(t *testing.T, store *memoryStore, want int32, description string) {
	t.Helper()
	if got := store.updateCalls.Load(); got != want {
		t.Fatalf("store updates %s = %d, want %d", description, got, want)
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
