package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	generatedRoutes "github.com/ivanov-gv/cg-map/services/backend/gen/routes"
	serverLive "github.com/ivanov-gv/cg-map/services/backend/internal/server/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	routeService "github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/samber/mo"
)

const (
	infraConfigPathEnvironment = "ENCORE_INFRA_CONFIG_PATH"
	testServiceProcessEnv      = "CGMAP_ENCORE_TEST_SERVICE_PROCESS"
	testServiceSecretEnv       = "CGMAP_ENCORE_TEST_SECRET"
)

// TestMain requires the harness config so SDK tests never start a user's Encore daemon.
func TestMain(m *testing.M) {
	if os.Getenv(infraConfigPathEnvironment) == "" {
		_, _ = fmt.Fprintln(os.Stderr, "ENCORE_INFRA_CONFIG_PATH is required; run tools/test-with-redis.sh")
		os.Exit(1)
	}
	if os.Getenv(testServiceProcessEnv) == "1" {
		if err := run(os.Getenv(testServiceSecretEnv)); err != nil {
			_, _ = fmt.Fprintf(os.Stderr, "test service: %v\n", err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func TestShutdownLiveHostWrapsWatchWaitError(t *testing.T) {
	liveService := serviceLive.NewService(routeService.NewNetwork(generatedRoutes.Variants), carparks.NewService())
	broadcaster := serviceLive.NewBroadcaster(liveService)
	liveHandler := serverLive.NewHandler(broadcaster, mo.None[serverLive.ReportPart](), serverLive.NewNoopRecorder())
	hostStopped := make(chan struct{})
	close(hostStopped)
	drainContext, cancelDrain := context.WithCancel(context.Background())
	cancelDrain()

	err := shutdownLiveHost(drainContext, func() {}, hostStopped, broadcaster, liveHandler)

	if err == nil || !strings.Contains(err.Error(), "liveHandler.Wait:") {
		t.Fatalf("shutdown error = %v, want liveHandler.Wait context", err)
	}
	if !errors.Is(err, context.Canceled) {
		t.Errorf("shutdown error = %v, want context cancellation cause", err)
	}
}

func TestNewHTTPMuxRedirectsRootToLive(t *testing.T) {
	liveService := serviceLive.NewService(routeService.NewNetwork(generatedRoutes.Variants), carparks.NewService())
	broadcaster := serviceLive.NewBroadcaster(liveService)
	t.Cleanup(broadcaster.Close)
	host := serviceLive.NewHost(&store{}, liveService, broadcaster, time.Now)
	liveHandler := serverLive.NewHandler(broadcaster, mo.Some(serverLive.ReportPart{
		Secret: "report-secret",
		Accept: host.Accept,
	}), serverLive.NewNoopRecorder())
	mux := newHTTPMux(liveHandler)
	request := httptest.NewRequest(http.MethodGet, "/", nil)
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)

	if response.Code != http.StatusTemporaryRedirect || response.Header().Get("Location") != "/live" {
		t.Fatalf("root response = %d, Location %q, want redirect to /live", response.Code, response.Header().Get("Location"))
	}
}

// The Encore SDK exposes no test reader, so this proves the recorder calls do not panic.
func TestMetricsRecorderDoesNotPanicWithSDK(_ *testing.T) {
	recorder := newMetricsRecorder()
	for _, outcome := range []serverLive.ReportOutcome{
		serverLive.ReportOutcomeAccepted,
		serverLive.ReportOutcomeUnauthenticated,
		serverLive.ReportOutcomeInvalid,
		serverLive.ReportOutcomeClockMismatch,
		serverLive.ReportOutcomeUnavailable,
		serverLive.ReportOutcomeOther,
	} {
		recorder.ReportReceived(outcome)
	}
	recorder.StreamOpened()
	recorder.StreamRefused()
	recorder.StateSent()
	recorder.StreamClosed()
}
