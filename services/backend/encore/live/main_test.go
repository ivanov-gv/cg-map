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
)

const (
	infraConfigPathEnvironment = "ENCORE_INFRA_CONFIG_PATH"
	testServiceProcessEnv      = "CGMAP_ENCORE_TEST_SERVICE_PROCESS"
	testServiceSecretEnv       = "CGMAP_ENCORE_TEST_SECRET"
)

// TestMain requires the harness config so SDK tests never start a user's Encore daemon.
func TestMain(m *testing.M) {
	if os.Getenv(infraConfigPathEnvironment) == "" {
		_, _ = fmt.Fprintln(os.Stderr, "ENCORE_INFRA_CONFIG_PATH is required; run tools/test-with-postgres.sh")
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
	watchHandler := serverLive.NewWatchHandler(broadcaster)
	hostStopped := make(chan struct{})
	close(hostStopped)
	drainContext, cancelDrain := context.WithCancel(context.Background())
	cancelDrain()

	err := shutdownLiveHost(drainContext, func() {}, hostStopped, broadcaster, watchHandler)

	if err == nil || !strings.Contains(err.Error(), "watchHandler.Wait:") {
		t.Fatalf("shutdown error = %v, want watchHandler.Wait context", err)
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
	mux := newHTTPMux("report-secret", host, serverLive.NewWatchHandler(broadcaster))
	request := httptest.NewRequest(http.MethodGet, "/", nil)
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, request)

	if response.Code != http.StatusTemporaryRedirect || response.Header().Get("Location") != "/live" {
		t.Fatalf("root response = %d, Location %q, want redirect to /live", response.Code, response.Header().Get("Location"))
	}
}
