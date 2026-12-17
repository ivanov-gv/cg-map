package main

import (
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/live/v1/livev1connect"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/transport/v1/transportv1connect"
	generatedRoutes "github.com/ivanov-gv/cg-map/services/backend/gen/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/client/pmtiles"
	"github.com/ivanov-gv/cg-map/services/backend/internal/server/layers"
	serverLive "github.com/ivanov-gv/cg-map/services/backend/internal/server/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/server/transport"
	"github.com/ivanov-gv/cg-map/services/backend/internal/server/web"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/carparks"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	routeService "github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
	"github.com/samber/lo"
)

// maxRPCRequestBytes bounds RPC request bodies; the read-only API takes no real input.
const maxRPCRequestBytes = 1024

var (
	errNoArchive        = errors.New("no *.pmtiles archive found")
	errMultipleArchives = errors.New("several *.pmtiles archives found; pass -archive")
)

// app holds the server's routes and the resources they share
type app struct {
	handler        http.Handler
	archive        *pmtiles.Archive
	archiveName    string
	observer       *vehicles.Observer
	broadcaster    *live.Broadcaster
	watchWaiter    *serverLive.WatchHandler
	isShuttingDown atomic.Bool
}

// newApp opens the layers archive (archivePath, or the single *.pmtiles in <directory>/data)
// and routes the APIs, health checks, web config and static files. publicURL, if set, is the base of
// tile URLs in TileJSON. vehicleSource supplies the transport APIs and may also implement live.CarParkSource.
func newApp(directory, archivePath, publicURL string, vehicleSource vehicles.Source) (*app, error) {
	// locate the archive the web artifact ships with, unless one is given explicitly
	if archivePath == "" {
		foundArchivePath, err := findArchive(filepath.Join(directory, "data"))
		if err != nil {
			return nil, fmt.Errorf("findArchive [directory='%s']: %w", directory, err)
		}
		archivePath = foundArchivePath
	}

	archive, err := pmtiles.Open(archivePath)
	if err != nil {
		return nil, fmt.Errorf("pmtiles.Open [path='%s']: %w", archivePath, err)
	}
	archiveName := filepath.Base(archivePath)
	layersHandler, err := layers.NewHandler(archive, archiveName, layers.WithPublicURL(publicURL))
	if err != nil {
		_ = archive.Close()
		return nil, fmt.Errorf("layers.NewHandler [archive='%s']: %w", archiveName, err)
	}

	liveService := live.NewService(routeService.NewNetwork(generatedRoutes.Variants), carparks.NewService())
	broadcaster := live.NewBroadcaster(liveService)
	if carParkSource, hasCarParkSource := vehicleSource.(live.CarParkSource); hasCarParkSource {
		vehicleSource = live.NewCollector(vehicleSource, carParkSource, broadcaster)
	}

	// both transport APIs read through the observer, so they share one cache and direction history
	observer := vehicles.NewObserver(vehicles.NewFeed(vehicleSource, time.Now), vehicles.DefaultPollInterval)

	_app := &app{archive: archive, archiveName: archiveName, observer: observer, broadcaster: broadcaster}

	connectServer := connect.NewServer()
	transportv1connect.RegisterTransportServiceHandler(connectServer, transport.NewServer(observer))

	routes := http.NewServeMux()
	_app.watchWaiter = registerLiveRoutes(connectServer, routes, broadcaster)
	connectRoutes := http.NewServeMux()
	connecthttp.Mount(connectRoutes, connectServer, connecthttp.WithReadMaxBytes(maxRPCRequestBytes))
	routes.Handle("/cgmap.live.v1.LiveService/", serverLive.NewReportAuthHandler("", connectRoutes))
	routes.Handle("/cgmap.transport.v1.TransportService/", connectRoutes)
	routes.Handle(layers.Path, layersHandler)
	routes.Handle(layers.Path+"/", layersHandler)
	routes.Handle(transport.VehiclesPath, transport.NewVehiclesHandler(observer))
	routes.HandleFunc("/api", web.ServeAPINotFound)
	routes.HandleFunc("/api/", web.ServeAPINotFound)
	routes.HandleFunc(web.ConfigPath, web.ServeConfig)
	routes.HandleFunc("/healthz", web.ServeLiveness)
	routes.HandleFunc("/readyz", web.NewReadinessHandler(_app.isShuttingDown.Load, observer.Ready))
	routes.Handle("/", web.NewStaticHandler(directory))
	_app.handler = routes
	return _app, nil
}

// registerLiveRoutes wires the live RPC and live test page to the server mux.
func registerLiveRoutes(connectServer *connect.Server, routes *http.ServeMux, broadcaster *live.Broadcaster) *serverLive.WatchHandler {
	watchHandler := serverLive.NewWatchHandler(broadcaster)
	liveHandler := serverLive.NewReportHandler(watchHandler, "", nil)
	livev1connect.RegisterLiveServiceHandler(connectServer, liveHandler)
	routes.Handle("GET /live", serverLive.NewPageHandler())
	return watchHandler
}

// Close closes live viewers and releases the archive.
func (a *app) Close() error {
	a.broadcaster.Close()
	if err := a.archive.Close(); err != nil {
		return fmt.Errorf("archive.Close [archive='%s']: %w", a.archiveName, err)
	}
	return nil
}

// findArchive returns the only *.pmtiles file in directory
func findArchive(directory string) (string, error) {
	archivePaths, err := filepath.Glob(filepath.Join(directory, "*.pmtiles"))
	if err != nil {
		return "", fmt.Errorf("filepath.Glob [directory='%s']: %w", directory, err)
	}
	if len(archivePaths) == 0 {
		return "", errNoArchive
	}
	if len(archivePaths) > 1 {
		return "", fmt.Errorf("%w: %s", errMultipleArchives, strings.Join(archivePaths, ", "))
	}
	archivePath, _ := lo.First(archivePaths)
	return archivePath, nil
}
