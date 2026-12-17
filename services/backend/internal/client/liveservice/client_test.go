package liveservice

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	livev1 "github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1/livev1connect"
	generatedRoutes "github.com/ivanov-gv/cg-map/services/backend/gen/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	serverLive "github.com/ivanov-gv/cg-map/services/backend/internal/server/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/samber/lo"
	"github.com/samber/mo"
	"google.golang.org/protobuf/proto"
)

const reportTestSecret = "report-secret"

func TestSendRoundTripsReportsWithNilParts(t *testing.T) {
	secret := "report-secret"
	wantReports := []modelLive.Report{
		{
			Vehicles: mo.Some(modelLive.VehicleReport{
				CheckedAt: time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC),
				Rows:      []modelLive.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
			}),
		},
		{
			CarParks: mo.Some(carpark.Report{
				UpdatedAt: time.Date(2026, 12, 15, 21, 18, 24, 0, time.UTC),
				CarParks:  []carpark.CarPark{{ID: 5}},
			}),
		},
	}

	for _, wantReport := range wantReports {
		t.Run(fmt.Sprintf("vehicles=%t car-parks=%t", wantReport.Vehicles.IsPresent(), wantReport.CarParks.IsPresent()), func(t *testing.T) {
			submittedReports := make(chan *livev1.SubmitReportRequest, 1)
			connectServer := connect.NewServer()
			livev1connect.RegisterLiveServiceHandler(connectServer, &reportReceiver{submittedReports: submittedReports})
			routes := http.NewServeMux()
			connecthttp.Mount(routes, connectServer)
			server := httptest.NewServer(routes)
			defer server.Close()

			client := NewClient(server.URL, secret)
			if err := client.Send(context.Background(), wantReport); err != nil {
				t.Fatalf("Send() error = %v", err)
			}

			if gotRequest := <-submittedReports; !proto.Equal(gotRequest, toSubmitReportRequest(wantReport)) {
				t.Errorf("SubmitReport request = %v, want %v", gotRequest, toSubmitReportRequest(wantReport))
			}
		})
	}
}

func TestSendCheckerReportToHostKeepsGoodVehicleAndCarParks(t *testing.T) {
	now := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	checker := newClientTestChecker([]modelLive.UpstreamVehicle{
		{Route: "6A", Longitude: 19.26, Latitude: 42.44},
		{Route: "unusable", Longitude: math.NaN(), Latitude: 42.44},
	}, now)
	report := checker.Check(context.Background())
	server, store, liveService := newReportTestServer(t, now)

	if err := NewClient(server.URL, reportTestSecret).Send(context.Background(), report); err != nil {
		t.Fatalf("send checker report: %v", err)
	}
	saved, err := store.Load(context.Background())
	if err != nil {
		t.Fatalf("load saved state: %v", err)
	}
	snapshot := liveService.Snapshot(saved.State, now)
	trustedVehicles, hasVehicles := snapshot.Vehicles.Get()
	vehicle, hasVehicle := lo.First(trustedVehicles.Vehicles)
	if !hasVehicles || !hasVehicle || vehicle.Line != "6A" {
		t.Fatalf("trusted vehicles = %+v, want the good 6A bus", trustedVehicles.Vehicles)
	}
	trustedCarParks, hasCarParks := snapshot.CarParks.Get()
	if !hasCarParks || trustedCarParks.CarParks[5].FreeSpots != 308 {
		t.Fatalf("trusted car parks = %+v, want car park 5 with 308 free spots", trustedCarParks)
	}
}

func TestSendCheckerReportWithOnlyUnusableVehiclesKeepsCarParks(t *testing.T) {
	now := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	checker := newClientTestChecker([]modelLive.UpstreamVehicle{
		{Route: "unusable", Longitude: math.NaN(), Latitude: 42.44},
	}, now)
	report := checker.Check(context.Background())

	logs := &synchronizedLogBuffer{}
	originalLogOutput := log.Writer()
	log.SetOutput(logs)
	defer log.SetOutput(originalLogOutput)
	server, store, liveService := newReportTestServer(t, now)
	if err := NewClient(server.URL, reportTestSecret).Send(context.Background(), report); err != nil {
		t.Fatalf("send checker report: %v", err)
	}
	saved, err := store.Load(context.Background())
	if err != nil {
		t.Fatalf("load saved state: %v", err)
	}
	snapshot := liveService.Snapshot(saved.State, now)
	if snapshot.Vehicles.IsPresent() {
		t.Errorf("trusted vehicles = %+v, want none", snapshot.Vehicles)
	}
	trustedCarParks, hasCarParks := snapshot.CarParks.Get()
	if !hasCarParks || trustedCarParks.CarParks[5].FreeSpots != 308 {
		t.Errorf("trusted car parks = %+v, want car park 5 with 308 free spots", trustedCarParks)
	}

	joinedLogs := logs.String()
	if !strings.Contains(joinedLogs, "live report: part refused") || !strings.Contains(joinedLogs, "vehicles.Normalize [rows=1]") {
		t.Errorf("logs = %q, want the refused vehicle normalization", joinedLogs)
	}
}

type clientTestVehicleSource func(context.Context) ([]modelLive.UpstreamVehicle, error)

func (source clientTestVehicleSource) Vehicles(ctx context.Context) ([]modelLive.UpstreamVehicle, error) {
	return source(ctx)
}

type clientTestCarParkSource func(context.Context) (carpark.Report, error)

func (source clientTestCarParkSource) CarParks(ctx context.Context) (carpark.Report, error) {
	return source(ctx)
}

func newClientTestChecker(rows []modelLive.UpstreamVehicle, now time.Time) *serviceLive.Checker {
	return serviceLive.NewChecker(
		clientTestVehicleSource(func(context.Context) ([]modelLive.UpstreamVehicle, error) {
			return rows, nil
		}),
		clientTestCarParkSource(func(context.Context) (carpark.Report, error) {
			return carpark.Report{
				UpdatedAt: now,
				CarParks:  []carpark.CarPark{{ID: 5, FreeSpots: mo.Some(308)}},
			}, nil
		}),
		func() time.Time { return now },
	)
}

func newReportTestServer(
	t *testing.T,
	now time.Time,
) (*httptest.Server, *reportTestStore, *serviceLive.Service) {
	t.Helper()
	liveService := serviceLive.NewService(routes.NewNetwork(generatedRoutes.Variants), carparks.NewService())
	store := &reportTestStore{}
	broadcaster := serviceLive.NewBroadcaster(liveService)
	t.Cleanup(broadcaster.Close)
	host := serviceLive.NewHost(store, liveService, broadcaster, func() time.Time { return now })
	liveHandler := serverLive.NewHandler(broadcaster, mo.Some(serverLive.ReportPart{
		Secret: reportTestSecret,
		Accept: host.Accept,
	}), serverLive.NewNoopRecorder())
	connectServer := connect.NewServer(liveHandler.ReportInterceptor())
	livev1connect.RegisterLiveServiceHandler(connectServer, liveHandler)
	connectRoutes := http.NewServeMux()
	connecthttp.Mount(connectRoutes, connectServer, connecthttp.WithReadMaxBytes(serverLive.MaxReportBodyBytes))
	server := httptest.NewServer(connectRoutes)
	t.Cleanup(server.Close)
	return server, store, liveService
}

type synchronizedLogBuffer struct {
	mutex sync.Mutex
	bytes.Buffer
}

func (buffer *synchronizedLogBuffer) Write(value []byte) (int, error) {
	buffer.mutex.Lock()
	defer buffer.mutex.Unlock()
	return buffer.Buffer.Write(value)
}

func (buffer *synchronizedLogBuffer) String() string {
	buffer.mutex.Lock()
	defer buffer.mutex.Unlock()
	return buffer.Buffer.String()
}

type reportTestStore struct {
	mutex sync.Mutex
	saved modelLive.Saved
}

func (store *reportTestStore) Load(ctx context.Context) (modelLive.Saved, error) {
	if err := ctx.Err(); err != nil {
		return modelLive.Saved{}, err
	}
	store.mutex.Lock()
	defer store.mutex.Unlock()
	return store.saved, nil
}

func (store *reportTestStore) Update(
	ctx context.Context,
	change func(modelLive.State) modelLive.State,
) (modelLive.Saved, error) {
	if err := ctx.Err(); err != nil {
		return modelLive.Saved{}, err
	}
	store.mutex.Lock()
	defer store.mutex.Unlock()
	store.saved = modelLive.Saved{
		Version: store.saved.Version + 1,
		State:   change(store.saved.State),
	}
	return store.saved, nil
}

func (store *reportTestStore) SavedVersions(ctx context.Context) <-chan int64 {
	versions := make(chan int64)
	go func() {
		<-ctx.Done()
		close(versions)
	}()
	return versions
}

func TestSendDoesNotFollowRedirect(t *testing.T) {
	var redirectedRequests atomic.Int32
	redirectTarget := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		redirectedRequests.Add(1)
	}))
	defer redirectTarget.Close()

	redirectServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, redirectTarget.URL, http.StatusTemporaryRedirect)
	}))
	defer redirectServer.Close()

	err := NewClient(redirectServer.URL, "report-secret").Send(context.Background(), modelLive.Report{})
	if err == nil {
		t.Fatal("Send() succeeded after a redirect")
	}
	if got := redirectedRequests.Load(); got != 0 {
		t.Errorf("redirect target received %d requests, want none", got)
	}
}

func TestSendPreservesConnectError(t *testing.T) {
	errorAnswer := strings.Repeat("x", 1<<10+1) + "untrusted tail"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusServiceUnavailable)
		_ = json.NewEncoder(w).Encode(map[string]string{"code": "unavailable", "message": errorAnswer})
	}))
	defer server.Close()

	err := NewClient(server.URL, "report-secret").Send(context.Background(), modelLive.Report{})
	if err == nil {
		t.Fatal("Send() succeeded for a service error")
	}
	if gotCode := connect.CodeOf(err); gotCode != connect.CodeUnavailable {
		t.Errorf("Send() error code = %s, want unavailable", gotCode)
	}
	if !strings.Contains(err.Error(), errorAnswer) {
		t.Errorf("error does not preserve the Connect response: %q", err)
	}
	if !strings.Contains(err.Error(), fmt.Sprintf("liveService.SubmitReport [procedure='%s']:", reportPath)) {
		t.Errorf("error = %q, want procedure context", err)
	}
}

func TestNewClientUsesFiveSecondTimeout(t *testing.T) {
	client := NewClient("https://service.example", "report-secret")
	if got := client.httpClient.Timeout; got != 5*time.Second {
		t.Errorf("client timeout = %s, want 5s", got)
	}
}
