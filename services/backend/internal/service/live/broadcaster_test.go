package live

import (
	"reflect"
	"testing"
	"testing/synctest"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/geo"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
)

func TestBroadcasterSendsCurrentMessageToEverySubscriber(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		broadcaster := NewBroadcaster()
		defer broadcaster.Close()

		now := time.Now()
		state := broadcasterTestState(now, now, 308)
		broadcaster.Publish(state)
		firstUpdates, cancelFirst := broadcaster.Subscribe()
		defer cancelFirst()
		secondUpdates, cancelSecond := broadcaster.Subscribe()
		defer cancelSecond()

		firstMessage := <-firstUpdates
		secondMessage := <-secondUpdates
		wantMessage := state.Message(now)
		if !reflect.DeepEqual(firstMessage, wantMessage) || !reflect.DeepEqual(secondMessage, wantMessage) {
			t.Fatalf("initial messages = (%+v, %+v), want %+v", firstMessage, secondMessage, wantMessage)
		}

		updatedState := broadcasterTestState(now, now, 301)
		broadcaster.Publish(updatedState)
		firstMessage = <-firstUpdates
		secondMessage = <-secondUpdates
		if !reflect.DeepEqual(firstMessage, secondMessage) {
			t.Fatalf("subscriber messages differ: %+v and %+v", firstMessage, secondMessage)
		}
		if got := firstMessage.CarParks.FreeSpots[0].FreeSpots; got != 301 {
			t.Fatalf("broadcast car park count = %d, want 301", got)
		}
	})
}

func TestBroadcasterKeepsVersionZeroEmpty(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		broadcaster := NewBroadcaster()
		defer broadcaster.Close()

		now := time.Now()
		broadcaster.publishVersioned(0, broadcasterTestState(now, now, 308))
		updates, cancel := broadcaster.Subscribe()
		defer cancel()

		message := <-updates
		if message.Vehicles != nil || message.CarParks != nil {
			t.Fatalf("version zero message = %+v, want the empty state", message)
		}
	})
}

func TestBroadcasterSlowSubscriberGetsOnlyNewestMessage(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		broadcaster := NewBroadcaster()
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
		want := newestState.Message(now)
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("slow subscriber message = %+v, want newest %+v", got, want)
		}
		select {
		case olderMessage := <-updates:
			t.Fatalf("slow subscriber received an older message: %+v", olderMessage)
		default:
		}
	})
}

func TestBroadcasterExpiresEachPartIndependently(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		broadcaster := NewBroadcaster()
		defer broadcaster.Close()

		baseTime := time.Now()
		state := broadcasterTestState(baseTime, baseTime.Add(30*time.Second), 308)
		broadcaster.Publish(state)
		updates, cancel := broadcaster.Subscribe()
		defer cancel()

		initialMessage := <-updates
		if initialMessage.Vehicles == nil || initialMessage.CarParks == nil {
			t.Fatalf("initial message = %+v, want both parts", initialMessage)
		}

		vehicleExpiredMessage := <-updates
		if vehicleExpiredMessage.Vehicles != nil || vehicleExpiredMessage.CarParks == nil {
			t.Fatalf("message after vehicle expiry = %+v, want only car parks", vehicleExpiredMessage)
		}

		carParkExpiredMessage := <-updates
		if carParkExpiredMessage.Vehicles != nil || carParkExpiredMessage.CarParks != nil {
			t.Fatalf("message after car park expiry = %+v, want neither part", carParkExpiredMessage)
		}
	})
}

func TestBroadcasterSchedulesExpiryFromPublishTime(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		broadcaster := NewBroadcaster()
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

func TestBroadcasterSubscribeBuildsMessageAtCurrentTime(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		broadcaster := NewBroadcaster()
		defer broadcaster.Close()

		publishedAt := time.Now()
		state := broadcasterTestState(publishedAt, publishedAt, 308)
		state.LastMovement.TrustedUntil = publishedAt.Add(5 * time.Second)
		state.LastCarPark.UpdatedAt = publishedAt.Add(-55 * time.Second)
		broadcaster.Publish(state)

		time.Sleep(10 * time.Second)
		updates, cancel := broadcaster.Subscribe()
		defer cancel()

		got := <-updates
		want := state.Message(time.Now())
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("subscription message = %+v, want current message %+v", got, want)
		}
	})
}

func TestBroadcasterCancelIsIdempotentAndCloseStopsTimer(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		broadcaster := NewBroadcaster()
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

func broadcasterTestState(vehicleCheckedAt, carParkUpdatedAt time.Time, freeSpots int) State {
	return State{
		LastMovement: vehicles.Movement{
			StartsAt:     vehicleCheckedAt,
			TrustedUntil: vehicleCheckedAt.Add(maxReportAge),
			Vehicles: []vehicles.MovingVehicle{{
				ID:   "1",
				Line: "6A",
				Positions: []vehicles.MovingPosition{{
					Position: geo.Position{Longitude: 19.26, Latitude: 42.44},
				}},
			}},
		},
		LastCarPark: carparks.Report{
			UpdatedAt: carParkUpdatedAt,
			CarParks: []carparks.CarPark{{
				ID:        5,
				FreeSpots: &freeSpots,
			}},
		},
	}
}
