package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	liveClient "github.com/ivanov-gv/cg-map/services/backend/internal/client/liveservice"
	serverLive "github.com/ivanov-gv/cg-map/services/backend/internal/server/live"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
)

func TestParseConfigRequiresURLAndSecretAndRestrictsHTTP(t *testing.T) {
	const secret = "startup-secret"
	testCases := []struct {
		name       string
		serviceURL string
		secret     string
		wantError  bool
	}{
		{name: "missing URL", secret: secret, wantError: true},
		{name: "missing secret", serviceURL: "https://service.example", wantError: true},
		{name: "HTTPS", serviceURL: "https://service.example", secret: secret},
		{name: "localhost HTTP", serviceURL: "http://localhost:8080", secret: secret},
		{name: "loopback HTTP", serviceURL: "http://127.0.0.1:8080", secret: secret},
		{name: "remote HTTP", serviceURL: "http://service.example", secret: secret, wantError: true},
		{name: "unsupported scheme", serviceURL: "ftp://localhost", secret: secret, wantError: true},
		{name: "missing host", serviceURL: "https://", secret: secret, wantError: true},
		{name: "empty query", serviceURL: "https://service.example?", secret: secret, wantError: true},
		{name: "empty fragment", serviceURL: "https://service.example#", secret: secret, wantError: true},
	}

	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			_, err := parseConfig(testCase.serviceURL, testCase.secret)
			if (err != nil) != testCase.wantError {
				t.Fatalf("parseConfig() error = %v, want error %t", err, testCase.wantError)
			}
			if err != nil && strings.Contains(err.Error(), secret) {
				t.Errorf("startup error includes secret: %v", err)
			}
		})
	}
}

func TestWatchDoesNotOverlapChecksAndSends(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ticks := make(chan time.Time, 1)
		checkStarted := make(chan struct{}, 2)
		releaseCheck := make(chan struct{})
		var checkCalls atomic.Int32
		checker := checkerFunc(func(context.Context) serviceLive.Report {
			if checkCalls.Add(1) == 1 {
				checkStarted <- struct{}{}
				<-releaseCheck
				return serviceLive.Report{}
			}
			checkStarted <- struct{}{}
			return serviceLive.Report{}
		})

		sendStarted := make(chan struct{}, 1)
		releaseSend := make(chan struct{})
		var sendCalls atomic.Int32
		sender := senderFunc(func(context.Context, serviceLive.Report) error {
			if sendCalls.Add(1) == 1 {
				sendStarted <- struct{}{}
				<-releaseSend
			}
			return nil
		})

		ctx, cancel := context.WithCancel(context.Background())
		finished := make(chan struct{})
		go func() {
			watch(ctx, checker, sender, ticks, time.Now, func(string, ...any) {})
			close(finished)
		}()
		<-checkStarted
		ticks <- time.Now()
		synctest.Wait()
		if got := checkCalls.Load(); got != 1 {
			t.Fatalf("checks while the first check is blocked = %d, want 1", got)
		}

		close(releaseCheck)
		<-sendStarted
		synctest.Wait()
		if got := checkCalls.Load(); got != 1 {
			t.Fatalf("checks while the first send is blocked = %d, want 1", got)
		}

		close(releaseSend)
		<-checkStarted
		cancel()
		<-finished
	})
}

func TestWatchStopsWhenRequestIsCancelled(t *testing.T) {
	synctest.Test(t, func(*testing.T) {
		ticks := make(chan time.Time)
		requestStarted := make(chan struct{})
		requestCancelled := make(chan struct{})
		sender := senderFunc(func(ctx context.Context, _ serviceLive.Report) error {
			close(requestStarted)
			<-ctx.Done()
			close(requestCancelled)
			return ctx.Err()
		})
		checker := checkerFunc(func(context.Context) serviceLive.Report { return serviceLive.Report{} })
		ctx, cancel := context.WithCancel(context.Background())
		finished := make(chan struct{})
		go func() {
			watch(ctx, checker, sender, ticks, time.Now, func(string, ...any) {})
			close(finished)
		}()

		<-requestStarted
		cancel()
		<-requestCancelled
		<-finished
	})
}

func TestWatchForwardsCarParkPlace(t *testing.T) {
	const secret = "report-secret"
	const reportJSON = `{"CarParks":{"UpdatedAt":"2026-12-15T21:18:23Z","IsStale":false,"CarParks":[` +
		`{"ID":5,"FreeSpots":306,"Place":{"Name":"G4 - Bazar","Longitude":19.244735,"Latitude":42.448127}}]}}`
	var report serviceLive.Report
	if err := json.Unmarshal([]byte(reportJSON), &report); err != nil {
		t.Fatalf("json.Unmarshal [live report]: %v", err)
	}
	receivedReports := make(chan []byte, 1)
	server := httptest.NewServer(serverLive.NewReportHandler(secret, func(_ context.Context, received serviceLive.Report) error {
		data, err := json.Marshal(received)
		if err != nil {
			return err
		}
		receivedReports <- data
		return nil
	}))
	defer server.Close()

	ctx, cancel := context.WithCancel(context.Background())
	senderClient := liveClient.NewClient(server.URL, secret)
	sender := senderFunc(func(ctx context.Context, report serviceLive.Report) error {
		err := senderClient.Send(ctx, report)
		cancel()
		if err != nil {
			t.Fatalf("liveClient.Send: %v", err)
		}
		return nil
	})
	checker := checkerFunc(func(context.Context) serviceLive.Report { return report })
	watch(ctx, checker, sender, nil, time.Now, func(string, ...any) {})

	var got struct {
		CarParks struct {
			CarParks []struct {
				FreeSpots int             `json:"FreeSpots"`
				Place     json.RawMessage `json:"Place"`
			} `json:"CarParks"`
		} `json:"CarParks"`
	}
	if err := json.Unmarshal(<-receivedReports, &got); err != nil {
		t.Fatalf("json.Unmarshal [received report]: %v", err)
	}
	if len(got.CarParks.CarParks) != 1 {
		t.Fatalf("received car park report = %+v", got.CarParks)
	}
	for _, carPark := range got.CarParks.CarParks {
		if carPark.FreeSpots != 306 {
			t.Fatalf("received car park = %+v", carPark)
		}
		if place := string(carPark.Place); place != `{"Name":"G4 - Bazar","Longitude":19.244735,"Latitude":42.448127}` {
			t.Errorf("received place = %s", place)
		}
	}
}

func TestWatchLogsFailureAndRecoveryWhenServiceReturns(t *testing.T) {
	const secret = "report-secret"
	var isAvailable atomic.Bool
	attempts := make(chan struct{}, 2)
	server := httptest.NewServer(serverLive.NewReportHandler(secret, func(context.Context, serviceLive.Report) error {
		attempts <- struct{}{}
		if !isAvailable.Load() {
			return errors.New("service offline")
		}
		return nil
	}))
	defer server.Close()

	logs := make(chan string, 2)
	sender := liveClient.NewClient(server.URL, secret)
	checker := checkerFunc(func(context.Context) serviceLive.Report { return serviceLive.Report{} })
	ticks := make(chan time.Time)
	ctx, cancel := context.WithCancel(context.Background())
	finished := make(chan struct{})
	go func() {
		watch(ctx, checker, sender, ticks, time.Now, func(format string, arguments ...any) {
			logs <- fmt.Sprintf(format, arguments...)
		})
		close(finished)
	}()

	<-attempts
	if logLine := <-logs; !strings.Contains(logLine, "report send failed") {
		t.Fatalf("failure log = %q", logLine)
	}
	isAvailable.Store(true)
	ticks <- time.Now()
	<-attempts
	if logLine := <-logs; !strings.Contains(logLine, "report send recovered") {
		t.Fatalf("recovery log = %q", logLine)
	}
	cancel()
	<-finished
}

type checkerFunc func(context.Context) serviceLive.Report

func (check checkerFunc) Check(ctx context.Context) serviceLive.Report { return check(ctx) }

type senderFunc func(context.Context, serviceLive.Report) error

func (send senderFunc) Send(ctx context.Context, report serviceLive.Report) error {
	return send(ctx, report)
}
