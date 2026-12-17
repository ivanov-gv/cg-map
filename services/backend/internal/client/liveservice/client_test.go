package liveservice

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/carpark"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	serverLive "github.com/ivanov-gv/cg-map/services/backend/internal/server/live"
	"github.com/samber/mo"
)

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
