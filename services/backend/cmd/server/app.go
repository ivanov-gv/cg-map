package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	"github.com/ivanov-gv/cg-map/services/backend/gen/cgmap/transport/v1/transportv1connect"
	"github.com/ivanov-gv/cg-map/services/backend/internal/client/pmtiles"
	"github.com/ivanov-gv/cg-map/services/backend/internal/server/layers"
	serverLive "github.com/ivanov-gv/cg-map/services/backend/internal/server/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/server/transport"
	"github.com/ivanov-gv/cg-map/services/backend/internal/server/web"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	routeService "github.com/ivanov-gv/cg-map/services/backend/internal/service/routes"
	"github.com/ivanov-gv/cg-map/services/backend/internal/service/vehicles"
)

const (
	// maxRPCRequestBytes bounds RPC request bodies; the read-only API takes no real input.
	maxRPCRequestBytes  = 1024
	carParkCheckTimeout = 5 * time.Second
)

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
	streamWaiter   serverLive.StreamHandler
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

	broadcaster := live.NewBroadcaster()
	if carParkSource, hasCarParkSource := vehicleSource.(live.CarParkSource); hasCarParkSource {
		network, err := routeService.Load()
		if err != nil {
			broadcaster.Close()
			_ = archive.Close()
			return nil, fmt.Errorf("routes.Load: %w", err)
		}
		vehicleSource = &liveFeedSource{
			vehicleSource:   vehicleSource,
			carParkSource:   carParkSource,
			network:         network,
			broadcaster:     broadcaster,
			carParkFailures: service.NewFailureReporter("car parks: refresh failed", "car parks: check recovered"),
			logf:            log.Printf,
		}
	}

	// both transport APIs read through the observer, so they share one cache and direction history
	observer := vehicles.NewObserver(vehicles.NewFeed(vehicleSource, time.Now), vehicles.DefaultPollInterval)

	_app := &app{archive: archive, archiveName: archiveName, observer: observer, broadcaster: broadcaster}

	connectServer := connect.NewServer()
	transportv1connect.RegisterTransportServiceHandler(connectServer, transport.NewServer(observer))

	routes := http.NewServeMux()
	connecthttp.Mount(routes, connectServer, connecthttp.WithReadMaxBytes(maxRPCRequestBytes))
	routes.Handle(layers.Path, layersHandler)
	routes.Handle(layers.Path+"/", layersHandler)
	_app.streamWaiter = registerLiveRoutes(routes, broadcaster)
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

// registerLiveRoutes wires the live stream and its test inspector to the server mux.
func registerLiveRoutes(routes *http.ServeMux, broadcaster *live.Broadcaster) serverLive.StreamHandler {
	streamHandler := serverLive.NewStreamHandler(broadcaster)
	routes.Handle("/api/v1/live", streamHandler)
	routes.Handle("GET /live", serverLive.NewPageHandler())
	return streamHandler
}

// Close closes live streams and releases the archive.
func (a *app) Close() error {
	a.broadcaster.Close()
	return a.archive.Close()
}

// liveFeedSource updates the shared state as each upstream report arrives.
type liveFeedSource struct {
	vehicleSource   vehicles.Source
	carParkSource   live.CarParkSource
	network         *routeService.Network
	broadcaster     *live.Broadcaster
	carParkFailures service.FailureReporter
	logf            func(format string, arguments ...any)

	stateMutex            sync.Mutex
	state                 live.State
	carParkRequestMutex   sync.Mutex
	carParkRequestRunning bool
}

// Vehicles starts a car park check and returns the bus answer as soon as it arrives.
func (source *liveFeedSource) Vehicles(ctx context.Context) ([]vehicles.UpstreamVehicle, error) {
	source.startCarParkRequest(ctx)
	rows, err := source.vehicleSource.Vehicles(ctx)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	source.publish(live.Report{Vehicles: &live.VehicleReport{CheckedAt: now, Rows: rows}}, now)
	return rows, nil
}

func (source *liveFeedSource) startCarParkRequest(ctx context.Context) {
	source.carParkRequestMutex.Lock()
	if source.carParkRequestRunning {
		source.carParkRequestMutex.Unlock()
		return
	}
	source.carParkRequestRunning = true
	source.carParkRequestMutex.Unlock()

	go func() {
		defer func() {
			source.carParkRequestMutex.Lock()
			defer source.carParkRequestMutex.Unlock()
			source.carParkRequestRunning = false
		}()

		carParkContext, cancel := context.WithTimeout(context.WithoutCancel(ctx), carParkCheckTimeout)
		defer cancel()
		report, err := source.carParkSource.CarParks(carParkContext)
		now := time.Now()
		if logLine := source.carParkFailures.RecordOutcome(err, now); logLine != "" {
			source.logf("%s", logLine)
		}
		if err == nil {
			source.publish(live.Report{CarParks: &report}, now)
		}
	}()
}

func (source *liveFeedSource) publish(report live.Report, now time.Time) {
	source.stateMutex.Lock()
	defer source.stateMutex.Unlock()
	source.state = live.Apply(source.state, source.network, report, now)
	source.broadcaster.Publish(source.state)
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
	return archivePaths[0], nil
}
