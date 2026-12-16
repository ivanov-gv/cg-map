package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/client/epodgorica"
	serverLive "github.com/ivanov-gv/cg-map/services/backend/internal/server/live"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"sdk.encore.dev/v2"
	"sdk.encore.dev/v2/secrets"
	"sdk.encore.dev/v2/shutdown"
)

var liveReportSecret = secrets.New[string]("LiveReportSecret")

// reportChecker allows process tests to inject reports without contacting ePodgorica.
type reportChecker interface {
	Check(context.Context) serviceLive.Report
}

// main starts the service with the live ePodgorica checker.
func main() {
	upstream := epodgorica.NewClient(nil)
	checker := serviceLive.NewChecker(upstream, upstream, time.Now)
	if err := run(checker, liveReportSecret.Value()); err != nil {
		log.Fatal(err)
	}
}

// run wires the Encore HTTP server to the shared live host.
func run(checker reportChecker, reportSecret string) error {
	if reportSecret == "" {
		log.Print("LiveReportSecret is empty; refusing all reports")
	}

	network, err := routes.Load()
	if err != nil {
		return fmt.Errorf("load embedded routes: %w", err)
	}
	broadcaster := serviceLive.NewBroadcaster()
	host := serviceLive.NewHost(&store{}, checker, network, broadcaster, time.Now)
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
