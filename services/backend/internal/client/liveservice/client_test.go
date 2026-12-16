package liveservice

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	serverLive "github.com/ivanov-gv/cg-map/services/backend/internal/server/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
)

func TestSendRoundTripsReportsWithNilParts(t *testing.T) {
	secret := "report-secret"
	wantReports := []serviceLive.Report{
		{
			Vehicles: &serviceLive.VehicleReport{
				CheckedAt: time.Date(2026, 12, 15, 21, 18, 23, 900000000, time.UTC),
				Rows:      []vehicles.UpstreamVehicle{{Route: "6A", Longitude: 19.26, Latitude: 42.44}},
			},
		},
		{
			CarParks: &carparks.Report{
				UpdatedAt: time.Date(2026, 12, 15, 21, 18, 24, 0, time.UTC),
				CarParks:  []carparks.CarPark{{ID: 5}},
			},
		},
	}

	for _, wantReport := range wantReports {
		t.Run(fmt.Sprintf("vehicles=%t car-parks=%t", wantReport.Vehicles != nil, wantReport.CarParks != nil), func(t *testing.T) {
			gotReports := make(chan serviceLive.Report, 1)
			reportHandler := serverLive.NewReportHandler(secret, func(_ context.Context, report serviceLive.Report) error {
				gotReports <- report
				return nil
			})
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != reportPath {
					t.Errorf("request path = %q, want %q", r.URL.Path, reportPath)
				}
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

	err := NewClient(redirectServer.URL, "report-secret").Send(context.Background(), serviceLive.Report{})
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

	err := NewClient(server.URL, "report-secret").Send(context.Background(), serviceLive.Report{})
	if err == nil {
		t.Fatal("Send() succeeded for a service error")
	}
	gotAnswer := strings.TrimPrefix(err.Error(), fmt.Sprintf("service status %d: ", http.StatusServiceUnavailable))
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
