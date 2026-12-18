package live

import (
	"reflect"
	"testing"
	"testing/synctest"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/movement"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/samber/mo"
)

func TestBroadcasterSendsCurrentSnapshotToEverySubscriber(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		service := NewService(routes.NewNetwork(nil), carparks.NewService())
		broadcaster := NewBroadcaster(service)
		defer broadcaster.Close()

		now := time.Now()
		state := broadcasterTestState(now, now, 308)
		broadcaster.Publish(state)
		firstUpdates, cancelFirst := broadcaster.Subscribe()
		defer cancelFirst()
		secondUpdates, cancelSecond := broadcaster.Subscribe()
		defer cancelSecond()

		firstSnapshot := <-firstUpdates
		secondSnapshot := <-secondUpdates
		wantSnapshot := service.Snapshot(state, now)
		if !reflect.DeepEqual(firstSnapshot, wantSnapshot) || !reflect.DeepEqual(secondSnapshot, wantSnapshot) {
			t.Fatalf("initial snapshots = (%+v, %+v), want %+v", firstSnapshot, secondSnapshot, wantSnapshot)
		}

		updatedState := broadcasterTestState(now, now, 301)
		broadcaster.Publish(updatedState)
		firstSnapshot = <-firstUpdates
		secondSnapshot = <-secondUpdates
		if !reflect.DeepEqual(firstSnapshot, secondSnapshot) {
			t.Fatalf("subscriber snapshots differ: %+v and %+v", firstSnapshot, secondSnapshot)
		}
		trustedCarParks, isTrusted := firstSnapshot.CarParks.Get()
		if !isTrusted || trustedCarParks.CarParks[5].FreeSpots != 301 {
			t.Fatalf("broadcast car park count = %+v, want 301", trustedCarParks)
		}
	})
}

func TestBroadcasterKeepsVersionZeroEmpty(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		service := NewService(routes.NewNetwork(nil), carparks.NewService())
		broadcaster := NewBroadcaster(service)
		defer broadcaster.Close()

		now := time.Now()
		broadcaster.publishVersioned(0, broadcasterTestState(now, now, 308))
		updates, cancel := broadcaster.Subscribe()
		defer cancel()

		message := <-updates
		if message.Vehicles.IsPresent() || message.CarParks.IsPresent() {
			t.Fatalf("version zero message = %+v, want the empty state", message)
		}
	})
}

func TestBroadcasterDoesNotReplaceNewerStateWithLateOlderPublish(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		service := NewService(routes.NewNetwork(nil), carparks.NewService())
		broadcaster := NewBroadcaster(service)
		defer broadcaster.Close()

		now := time.Now()
		newerState := broadcasterTestState(now, now, 302)
		broadcaster.publishVersioned(2, newerState)
		broadcaster.publishVersioned(1, broadcasterTestState(now, now, 301))

		updates, cancel := broadcaster.Subscribe()
		defer cancel()
		got := <-updates
		want := service.Snapshot(newerState, now)
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("snapshot after late older publish = %+v, want version 2 state %+v", got, want)
		}
	})
}

func TestBroadcasterPublishesSnapshotAfterRefusedReport(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		service := NewService(routes.NewNetwork(nil), carparks.NewService())
		broadcaster := NewBroadcaster(service)
		defer broadcaster.Close()

		now := time.Now()
		state := broadcasterTestState(now, now, 308)
		broadcaster.Publish(state)
		updates, cancel := broadcaster.Subscribe()
		defer cancel()
		<-updates

		refusedReport := modelLive.Report{
			Vehicles: mo.Some(modelLive.VehicleReport{CheckedAt: now}),
		}
		if err := broadcaster.Apply(refusedReport, now); err == nil {
			t.Fatal("Apply accepted an out-of-order report")
		}

		select {
		case got := <-updates:
			want := service.Snapshot(state, time.Now())
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("snapshot after refused report = %+v, want current %+v", got, want)
			}
		default:
			t.Fatal("refused report did not publish the current snapshot")
		}
	})
}

func TestBroadcasterSlowSubscriberGetsOnlyNewestSnapshot(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		service := NewService(routes.NewNetwork(nil), carparks.NewService())
		broadcaster := NewBroadcaster(service)
		defer broadcaster.Close()

		now := time.Now()
		broadcaster.Publish(broadcasterTestState(now, now, 308))
		updates, cancel := broadcaster.Subscribe()
		defer cancel()
		<-updates

		broadcaster.Publish(broadcasterTestState(now, now, 301))
		newestState := broadcasterTestState(now, now, 299)
		broadcaster.Publish(newestState)

		got := <-updates
		want := service.Snapshot(newestState, now)
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("slow subscriber snapshot = %+v, want newest %+v", got, want)
		}
		select {
		case olderSnapshot := <-updates:
			t.Fatalf("slow subscriber received an older snapshot: %+v", olderSnapshot)
		default:
		}
	})
}

func TestBroadcasterExpiresEachPartIndependently(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		broadcaster := NewBroadcaster(NewService(routes.NewNetwork(nil), carparks.NewService()))
		defer broadcaster.Close()

		synctest.Wait()
		baseTime := time.Now()
		state := broadcasterTestState(baseTime, baseTime.Add(30*time.Second), 308)
		broadcaster.Publish(state)
		updates, cancel := broadcaster.Subscribe()
		defer cancel()

		initialSnapshot := <-updates
		if !initialSnapshot.Vehicles.IsPresent() || !initialSnapshot.CarParks.IsPresent() {
			t.Fatalf("initial snapshot = %+v, want both parts", initialSnapshot)
		}

		vehicleExpiredSnapshot := <-updates
		if vehicleExpiredSnapshot.Vehicles.IsPresent() || !vehicleExpiredSnapshot.CarParks.IsPresent() {
			t.Fatalf("snapshot after vehicle expiry = %+v, want only car parks", vehicleExpiredSnapshot)
		}

		carParkExpiredSnapshot := <-updates
		if carParkExpiredSnapshot.Vehicles.IsPresent() || carParkExpiredSnapshot.CarParks.IsPresent() {
			t.Fatalf("snapshot after car park expiry = %+v, want neither part", carParkExpiredSnapshot)
		}
	})
}

func TestBroadcasterSchedulesExpiryFromPublishTime(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		broadcaster := NewBroadcaster(NewService(routes.NewNetwork(nil), carparks.NewService()))
		defer broadcaster.Close()

		publishedAt := time.Now()
		state := broadcasterTestState(publishedAt, publishedAt.Add(-time.Hour), 308)
		state.LastMovement.TrustedUntil = publishedAt.Add(time.Nanosecond)
		broadcaster.Publish(state)

		wantExpiry := publishedAt.Add(2 * time.Nanosecond)
		if !broadcaster.nextExpiryAt.Equal(wantExpiry) {
			t.Fatalf("next expiry = %s, want 1 ns after the trust limit %s", broadcaster.nextExpiryAt, wantExpiry)
		}
	})
}

func TestBroadcasterSubscribeBuildsSnapshotAtCurrentTime(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		service := NewService(routes.NewNetwork(nil), carparks.NewService())
		broadcaster := NewBroadcaster(service)
		defer broadcaster.Close()

		publishedAt := time.Now()
		state := broadcasterTestState(publishedAt, publishedAt, 308)
		state.LastMovement.TrustedUntil = publishedAt.Add(5 * time.Second)
		state.LastCarPark = mo.Some(carpark.Report{
			UpdatedAt: publishedAt.Add(-55 * time.Second),
			CarParks:  []carpark.CarPark{{ID: 5, FreeSpots: mo.Some(308)}},
		})
		broadcaster.Publish(state)

		time.Sleep(10 * time.Second)
		updates, cancel := broadcaster.Subscribe()
		defer cancel()

		got := <-updates
		want := service.Snapshot(state, time.Now())
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("subscription snapshot = %+v, want current snapshot %+v", got, want)
		}
	})
}

func TestBroadcasterCancelIsIdempotentAndCloseStopsTimer(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		broadcaster := NewBroadcaster(NewService(routes.NewNetwork(nil), carparks.NewService()))
		baseTime := time.Now()
		broadcaster.Publish(broadcasterTestState(baseTime, baseTime, 308))
		firstUpdates, cancelFirst := broadcaster.Subscribe()
		secondUpdates, cancelSecond := broadcaster.Subscribe()
		<-firstUpdates
		<-secondUpdates

		cancelFirst()
		cancelFirst()
		if _, isOpen := <-firstUpdates; isOpen {
			t.Fatal("cancel did not close the first subscriber")
		}

		broadcaster.Close()
		if _, isOpen := <-secondUpdates; isOpen {
			t.Fatal("Close did not close the second subscriber")
		}
		cancelSecond()
		cancelSecond()
		broadcaster.Close()
		synctest.Wait()
		select {
		case <-broadcaster.stopped:
		default:
			t.Fatal("expiry goroutine still running after Close")
		}
	})
}

func TestBroadcasterSubscribeAfterCloseReturnsClosedChannel(t *testing.T) {
	broadcaster := NewBroadcaster(NewService(routes.NewNetwork(nil), carparks.NewService()))
	broadcaster.Close()

	updates, cancel := broadcaster.Subscribe()
	defer cancel()

	select {
	case _, isOpen := <-updates:
		if isOpen {
			t.Fatal("Subscribe after Close returned an open channel")
		}
	default:
		t.Fatal("Subscribe after Close returned a channel that did not close")
	}
}

func broadcasterTestState(vehicleCheckedAt, carParkUpdatedAt time.Time, freeSpots int) modelLive.State {
	return modelLive.State{
		LastMovement: movement.Movement{
			StartsAt:     vehicleCheckedAt,
			TrustedUntil: vehicleCheckedAt.Add(maxReportAge),
			Vehicles: []movement.MovingVehicle{{
				ID:   "1",
				Line: "6A",
				Positions: []movement.MovingPosition{{
					Position: geo.Position{Longitude: 19.26, Latitude: 42.44},
				}},
			}},
		},
		LastCarPark: mo.Some(carpark.Report{
			UpdatedAt: carParkUpdatedAt,
			CarParks: []carpark.CarPark{{
				ID:        5,
				FreeSpots: mo.Some(freeSpots),
			}},
		}),
	}
}
