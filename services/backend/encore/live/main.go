package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1/livev1connect"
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

	host, broadcaster, watchHandler := newLiveHost()
	mux := newHTTPMux(reportSecret, host, watchHandler)
	hostContext, stopHost := context.WithCancel(context.Background())
	hostStopped := make(chan struct{})
	shutdown.OnShutdown(func(drainContext context.Context) error {
		return shutdownLiveHost(drainContext, stopHost, hostStopped, broadcaster, watchHandler)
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

func newLiveHost() (*serviceLive.Host, *serviceLive.Broadcaster, *serverLive.WatchHandler) {
	liveService := serviceLive.NewService(routeService.NewNetwork(generatedRoutes.Variants), carparks.NewService())
	broadcaster := serviceLive.NewBroadcaster(liveService)
	host := serviceLive.NewHost(&store{}, liveService, broadcaster, time.Now)
	watchHandler := serverLive.NewWatchHandler(broadcaster)
	return host, broadcaster, watchHandler
}

func newHTTPMux(reportSecret string, host *serviceLive.Host, watchHandler *serverLive.WatchHandler) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/live", http.StatusTemporaryRedirect)
	})
	connectServer := connect.NewServer()
	liveHandler := serverLive.NewReportHandler(watchHandler, reportSecret, host.Accept)
	livev1connect.RegisterLiveServiceHandler(connectServer, liveHandler)
	connectRoutes := http.NewServeMux()
	connecthttp.Mount(connectRoutes, connectServer, connecthttp.WithReadMaxBytes(serverLive.MaxReportBodyBytes))
	mux.Handle("/cgmap.live.v1.LiveService/", serverLive.NewReportAuthHandler(reportSecret, connectRoutes))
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
	watchHandler *serverLive.WatchHandler,
) error {
	broadcaster.Close()
	watchError := watchHandler.Wait(drainContext)
	if watchError != nil {
		watchError = fmt.Errorf("watchHandler.Wait: %w", watchError)
	}
	stopHost()
	select {
	case <-hostStopped:
		return watchError
	case <-drainContext.Done():
		return errors.Join(watchError, fmt.Errorf("drainContext.Err [stage='waiting for live host']: %w", drainContext.Err()))
	}
}
