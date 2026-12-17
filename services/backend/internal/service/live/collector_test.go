package live

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/samber/mo"
)

type collectorTestSource struct {
	vehicles func(context.Context) ([]modelLive.UpstreamVehicle, error)
	carParks func(context.Context) (carpark.Report, error)
}

func (source *collectorTestSource) Vehicles(ctx context.Context) ([]modelLive.UpstreamVehicle, error) {
	return source.vehicles(ctx)
}

func (source *collectorTestSource) CarParks(ctx context.Context) (carpark.Report, error) {
	return source.carParks(ctx)
}

func TestCollectorEnforcesFiveSecondCarParkDeadlineWithoutDelayingVehicles(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		broadcaster := NewBroadcaster(NewService(routes.NewNetwork(nil), carparks.NewService()))
		defer broadcaster.Close()

		var logMutex sync.Mutex
		var loggedLines []string
		carParkTimedOut := make(chan time.Duration, 1)
		source := &collectorTestSource{
			vehicles: func(context.Context) ([]modelLive.UpstreamVehicle, error) {
				return []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}}, nil
			},
			carParks: func(ctx context.Context) (carpark.Report, error) {
				startedAt := time.Now()
				<-ctx.Done()
				carParkTimedOut <- time.Since(startedAt)
				return carpark.Report{}, ctx.Err()
			},
		}
		collector := NewCollector(source, source, broadcaster)
		collector.logf = func(format string, arguments ...any) {
			logMutex.Lock()
			defer logMutex.Unlock()
			loggedLines = append(loggedLines, fmt.Sprintf(format, arguments...))
		}

		callerContext, cancelCaller := context.WithCancel(context.Background())
		startedAt := time.Now()
		rows, err := collector.Vehicles(callerContext)
		cancelCaller()
		if err != nil || len(rows) != 1 {
			t.Fatalf("Vehicles() = (%v, %v), want 1 row without error", rows, err)
		}
		if elapsed := time.Since(startedAt); elapsed != 0 {
			t.Fatalf("Vehicles() waited %s for car parks", elapsed)
		}

		// Cancelling the caller must not cut short the 5 s car park deadline.
		time.Sleep(5 * time.Second)
		synctest.Wait()
		if gotTimeout := <-carParkTimedOut; gotTimeout != 5*time.Second {
			t.Fatalf("car park deadline = %s, want 5s", gotTimeout)
		}

		logMutex.Lock()
		joinedLogs := strings.Join(loggedLines, "\n")
		logMutex.Unlock()
		if !strings.Contains(joinedLogs, "carParkSource.CarParks [timeout=5s]") {
			t.Fatalf("timeout log = %q, want carParkSource.CarParks context", joinedLogs)
		}
	})
}

func TestCollectorLogsRefusedReports(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		broadcaster := NewBroadcaster(NewService(routes.NewNetwork(nil), carparks.NewService()))
		defer broadcaster.Close()

		var logMutex sync.Mutex
		var loggedLines []string
		source := &collectorTestSource{
			vehicles: func(context.Context) ([]modelLive.UpstreamVehicle, error) {
				return []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 0, Latitude: 0}}, nil
			},
			carParks: func(context.Context) (carpark.Report, error) {
				return carpark.Report{
					UpdatedAt: time.Now().Add(2 * time.Minute),
					CarParks:  []carpark.CarPark{{ID: 5, FreeSpots: mo.Some(10)}},
				}, nil
			},
		}
		collector := NewCollector(source, source, broadcaster)
		collector.logf = func(format string, arguments ...any) {
			logMutex.Lock()
			defer logMutex.Unlock()
			loggedLines = append(loggedLines, fmt.Sprintf(format, arguments...))
		}

		if _, err := collector.Vehicles(context.Background()); err != nil {
			t.Fatalf("Vehicles() error = %v", err)
		}
		synctest.Wait()

		logMutex.Lock()
		joinedLogs := strings.Join(loggedLines, "\n")
		logMutex.Unlock()
		if !strings.Contains(joinedLogs, "vehicles.Normalize [rows=1]") {
			t.Errorf("logs missing refused vehicle report reason: %q", joinedLogs)
		}
		if !strings.Contains(joinedLogs, "car park report clock [updatedAt=") {
			t.Errorf("logs missing refused car park report reason: %q", joinedLogs)
		}
	})
}

func TestCollectorStartsCarParkCheckForEachVehicleRequest(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		broadcaster := NewBroadcaster(NewService(routes.NewNetwork(nil), carparks.NewService()))
		defer broadcaster.Close()

		carParkRequests := make(chan struct{}, 3)
		source := &collectorTestSource{
			vehicles: func(context.Context) ([]modelLive.UpstreamVehicle, error) {
				return nil, nil
			},
			carParks: func(context.Context) (carpark.Report, error) {
				carParkRequests <- struct{}{}
				return carpark.Report{UpdatedAt: time.Now()}, nil
			},
		}
		collector := NewCollector(source, source, broadcaster)

		for requestNumber := range 3 {
			if requestNumber > 0 {
				time.Sleep(13 * time.Second)
			}
			if _, err := collector.Vehicles(context.Background()); err != nil {
				t.Fatalf("Vehicles() request %d: %v", requestNumber+1, err)
			}
			synctest.Wait()
			if got := len(carParkRequests); got != requestNumber+1 {
				t.Fatalf("car park requests after Vehicles() %d = %d, want %d", requestNumber+1, got, requestNumber+1)
			}
		}
	})
}
