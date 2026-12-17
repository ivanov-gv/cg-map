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

	liveService := serviceLive.NewService(routeService.NewNetwork(generatedRoutes.Variants), carparks.NewService())
	broadcaster := serviceLive.NewBroadcaster(liveService)
	host := serviceLive.NewHost(&store{}, liveService, broadcaster, time.Now)
	streamHandler := serverLive.NewStreamHandler(broadcaster)

	mux := http.NewServeMux()
	mux.Handle("POST /api/v1/live/reports", serverLive.NewReportHandler(reportSecret, host.Accept))
	mux.Handle("GET /api/v1/live", streamHandler)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})

	hostContext, stopHost := context.WithCancel(context.Background())
	hostStopped := make(chan struct{})
	shutdown.OnShutdown(func(drainContext context.Context) error {
		broadcaster.Close()
		streamError := streamHandler.Wait(drainContext)
		stopHost()
		select {
		case <-hostStopped:
			return streamError
		case <-drainContext.Done():
			return errors.Join(streamError, fmt.Errorf("drainContext.Err [stage='waiting for live host']: %w", drainContext.Err()))
		}
	})
	go func() {
		host.Run(hostContext)
		close(hostStopped)
	}()

	serveError := encore.Run(mux)
	stopHost()
	broadcaster.Close()
	<-hostStopped
	return serveError
}
