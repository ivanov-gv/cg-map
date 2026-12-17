package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"time"

	generatedRoutes "github.com/ivanov-gv/cg-map/services/backend/gen/routes"
	serverLive "github.com/ivanov-gv/cg-map/services/backend/internal/server/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	routeService "github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"sdk.encore.dev/v2"
	"sdk.encore.dev/v2/secrets"
	"sdk.encore.dev/v2/shutdown"
)

var liveReportSecret = secrets.New[string]("LiveReportSecret")

// main starts the service that receives live reports from the home server.
func main() {
	if err := run(liveReportSecret.Value()); err != nil {
		log.Fatal(err)
	}
}

// run wires the Encore HTTP server to the shared live host.
func run(reportSecret string) error {
	if reportSecret == "" {
		log.Print("LiveReportSecret is empty; refusing all reports")
	}

	host, broadcaster, streamHandler := newLiveHost()
	mux := newHTTPMux(reportSecret, host, streamHandler)
	hostContext, stopHost := context.WithCancel(context.Background())
	hostStopped := make(chan struct{})
	shutdown.OnShutdown(func(drainContext context.Context) error {
		return shutdownLiveHost(drainContext, stopHost, hostStopped, broadcaster, streamHandler)
	})
	startLiveHost(hostContext, host, hostStopped)

	serveError := encore.Run(mux)
	stopHost()
	broadcaster.Close()
	<-hostStopped
	if serveError != nil {
		return fmt.Errorf("encore.Run: %w", serveError)
	}
	return nil
}

func newLiveHost() (*serviceLive.Host, *serviceLive.Broadcaster, *serverLive.StreamHandler) {
	liveService := serviceLive.NewService(routeService.NewNetwork(generatedRoutes.Variants), carparks.NewService())
	broadcaster := serviceLive.NewBroadcaster(liveService)
	host := serviceLive.NewHost(&store{}, liveService, broadcaster, time.Now)
	streamHandler := serverLive.NewStreamHandler(broadcaster)
	return host, broadcaster, streamHandler
}

func newHTTPMux(reportSecret string, host *serviceLive.Host, streamHandler *serverLive.StreamHandler) *http.ServeMux {
	mux := http.NewServeMux()
	mux.Handle("POST /api/v1/live/reports", serverLive.NewReportHandler(reportSecret, host.Accept))
	mux.Handle("GET /api/v1/live", streamHandler)
	mux.Handle("GET /live", serverLive.NewPageHandler())
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	return mux
}

func startLiveHost(hostContext context.Context, host *serviceLive.Host, hostStopped chan<- struct{}) {
	go func() {
		host.Run(hostContext)
		close(hostStopped)
	}()
}

func shutdownLiveHost(
	drainContext context.Context,
	stopHost context.CancelFunc,
	hostStopped <-chan struct{},
	broadcaster *serviceLive.Broadcaster,
	streamHandler *serverLive.StreamHandler,
) error {
	broadcaster.Close()
	streamError := streamHandler.Wait(drainContext)
	if streamError != nil {
		streamError = fmt.Errorf("streamHandler.Wait: %w", streamError)
	}
	stopHost()
	select {
	case <-hostStopped:
		return streamError
	case <-drainContext.Done():
		return errors.Join(streamError, fmt.Errorf("drainContext.Err [stage='waiting for live host']: %w", drainContext.Err()))
	}
}
