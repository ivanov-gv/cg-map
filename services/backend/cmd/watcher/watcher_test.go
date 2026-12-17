package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1/livev1connect"
	liveClient "github.com/ivanov-gv/cg-map/services/backend/internal/client/liveservice"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	serverLive "github.com/ivanov-gv/cg-map/services/backend/internal/server/live"
	"github.com/samber/mo"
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
		{name: "localhost subdomain HTTP", serviceURL: "http://api.localhost:4000", secret: secret},
		{name: "uppercase subdomain with trailing dot HTTP", serviceURL: "http://API.LOCALHOST.:4000", secret: secret},
		{name: "IPv4 loopback HTTP", serviceURL: "http://127.0.0.1:8080", secret: secret},
		{name: "IPv6 loopback HTTP", serviceURL: "http://[::1]:8080", secret: secret},
		{name: "remote HTTP", serviceURL: "http://example.com", secret: secret, wantError: true},
		{name: "localhost example HTTP", serviceURL: "http://localhost.example.com", secret: secret, wantError: true},
		{name: "notlocalhost HTTP", serviceURL: "http://notlocalhost", secret: secret, wantError: true},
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
		checker := checkerFunc(func(context.Context) modelLive.Report {
			if checkCalls.Add(1) == 1 {
				checkStarted <- struct{}{}
				<-releaseCheck
				return modelLive.Report{}
			}
			checkStarted <- struct{}{}
			return modelLive.Report{}
		})

		sendStarted := make(chan struct{}, 1)
		releaseSend := make(chan struct{})
		var sendCalls atomic.Int32
		sender := senderFunc(func(context.Context, modelLive.Report) error {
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
		sender := senderFunc(func(ctx context.Context, _ modelLive.Report) error {
			close(requestStarted)
			<-ctx.Done()
			close(requestCancelled)
			return ctx.Err()
		})
		checker := checkerFunc(func(context.Context) modelLive.Report { return modelLive.Report{} })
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

func TestWatchLogsFailureAndRecoveryWhenServiceReturns(t *testing.T) {
	const secret = "report-secret"
	var isAvailable atomic.Bool
	attempts := make(chan struct{}, 2)
	liveHandler := serverLive.NewHandler(nil, mo.Some(serverLive.ReportPart{
		Secret: secret,
		Accept: func(context.Context, modelLive.Report) error {
			attempts <- struct{}{}
			if !isAvailable.Load() {
				return errors.New("service offline")
			}
			return nil
		},
	}), serverLive.NewNoopRecorder())
	connectServer := connect.NewServer(liveHandler.ReportInterceptor())
	livev1connect.RegisterLiveServiceHandler(connectServer, liveHandler)
	connectRoutes := http.NewServeMux()
	connecthttp.Mount(connectRoutes, connectServer)
	server := httptest.NewServer(connectRoutes)
	defer server.Close()

	logs := make(chan string, 2)
	sender := liveClient.NewClient(server.URL, secret)
	checker := checkerFunc(func(context.Context) modelLive.Report { return modelLive.Report{} })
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

type checkerFunc func(context.Context) modelLive.Report

func (check checkerFunc) Check(ctx context.Context) modelLive.Report { return check(ctx) }

type senderFunc func(context.Context, modelLive.Report) error

func (send senderFunc) Send(ctx context.Context, report modelLive.Report) error {
	return send(ctx, report)
}
