package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"time"

	serverLive "github.com/ivanov-gv/cg-map/services/backend/internal/server/live"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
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

	network, err := routes.Load()
	if err != nil {
		return fmt.Errorf("load embedded routes: %w", err)
	}
	broadcaster := serviceLive.NewBroadcaster()
	host := serviceLive.NewHost(&store{}, network, broadcaster, time.Now)
	streamHandler := serverLive.NewStreamHandler(broadcaster)

	mux := http.NewServeMux()
	mux.Handle("POST /api/v1/live/reports", serverLive.NewReportHandler(reportSecret, host.Accept))
	mux.Handle("GET /api/v1/live", streamHandler)
	mux.Handle("GET /live", serverLive.NewPageHandler())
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
			return errors.Join(streamError, fmt.Errorf("wait for live host: %w", drainContext.Err()))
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
