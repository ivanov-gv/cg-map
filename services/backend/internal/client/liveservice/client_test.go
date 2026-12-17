package liveservice

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	generatedRoutes "github.com/ivanov-gv/cg-map/services/backend/gen/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	serverLive "github.com/ivanov-gv/cg-map/services/backend/internal/server/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/samber/lo"
	"github.com/samber/mo"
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
			gotReports := make(chan modelLive.Report, 1)
			reportHandler := serverLive.NewReportHandler(secret, func(_ context.Context, report modelLive.Report) error {
				gotReports <- report
				return nil
			})
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != reportPath {
					t.Errorf("request path = %q, want %q", r.URL.Path, reportPath)
				}
				body, err := io.ReadAll(r.Body)
				if err != nil {
					t.Errorf("read report body: %v", err)
					return
				}
				assertMissingReportPartsAreNull(t, body, wantReport)
				r.Body = io.NopCloser(bytes.NewReader(body))
				reportHandler.ServeHTTP(w, r)
			}))
			defer server.Close()

			client := NewClient(server.URL, secret)
			if err := client.Send(context.Background(), wantReport); err != nil {
				t.Fatalf("Send() error = %v", err)
			}

			if gotReport := <-gotReports; !reflect.DeepEqual(gotReport, wantReport) {
				t.Errorf("received report = %#v, want %#v", gotReport, wantReport)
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
	server := httptest.NewServer(serverLive.NewReportHandler(reportTestSecret, host.Accept))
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

func assertMissingReportPartsAreNull(t *testing.T, body []byte, report modelLive.Report) {
	t.Helper()
	var encodedReport struct {
		Vehicles json.RawMessage
		CarParks json.RawMessage
	}
	if err := json.Unmarshal(body, &encodedReport); err != nil {
		t.Errorf("decode report body: %v", err)
		return
	}
	if !report.Vehicles.IsPresent() && string(encodedReport.Vehicles) != "null" {
		t.Errorf("missing vehicles part = %s, want null", encodedReport.Vehicles)
	}
	if !report.CarParks.IsPresent() && string(encodedReport.CarParks) != "null" {
		t.Errorf("missing car parks part = %s, want null", encodedReport.CarParks)
	}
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

func TestSendLimitsErrorAnswerToOneKilobyte(t *testing.T) {
	errorAnswer := strings.Repeat("x", maxErrorAnswerBytes+1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(errorAnswer))
	}))
	defer server.Close()

	err := NewClient(server.URL, "report-secret").Send(context.Background(), modelLive.Report{})
	if err == nil {
		t.Fatal("Send() succeeded for a service error")
	}
	gotAnswer := strings.TrimPrefix(err.Error(), fmt.Sprintf(
		"response [status=%d, answerBytes=%d]: %s: ",
		http.StatusServiceUnavailable,
		maxErrorAnswerBytes,
		errUnsuccessfulStatus,
	))
	if gotAnswer != strings.Repeat("x", maxErrorAnswerBytes) {
		t.Errorf("error answer length = %d, want %d", len(gotAnswer), maxErrorAnswerBytes)
	}
}

func TestNewClientUsesFiveSecondTimeout(t *testing.T) {
	client := NewClient("https://service.example", "report-secret")
	if got := client.httpClient.Timeout; got != 5*time.Second {
		t.Errorf("client timeout = %s, want 5s", got)
	}
}
