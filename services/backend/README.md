# Backend

Ownership: backend/editorial team. The Go server is an independent module using ConnectRPC and Protocol Buffers.
`cmd/server` ("Kompas") hosts the built web artifact, serves map layers from the release PMTiles archive, and serves
live transport from ePodgorica through GeoJSON and ConnectRPC APIs. `cmd/watcher` sends live reports to the separate
Encore module in `encore/`, which shares its latest state through Redis. `cmd/map-changes` and `cmd/generate-routes` are
tools. The server's `config.json` tells the web app to use its HTTP APIs (server mode). The published app on GitHub
Pages runs without this server in mock mode; see [web data modes](../../apps/web/README.md#data-modes).

## Run

`make -C apps/web dev` builds the web artifact and runs this server on it through `make run` here (`DEV_FLAGS` passes
extra flags, `ARTIFACT` and `PORT` choose what and where to serve). Directly:

Requires Go 1.26 or newer (the module pins the development toolchain). From this directory, after building the web
artifact at the repository root (`make -C apps/web build`):

```sh
go run ./cmd/server -dir ../../dist/web                # archive: the single *.pmtiles in <dir>/data; open http://127.0.0.1:8080/
go run ./cmd/server -dir ../../dist/web -live-transport=false   # no upstream calls; vehicles answer 503; stream is empty
go run ./cmd/server -dir ../../dist/web -archive /data/montenegro-0123456789abcdef.pmtiles -listen 127.0.0.1:9000 -public-url https://maps.example.com
go vet ./...
make lint                                              # golangci-lint, pinned in the Makefile; part of make check
go test -count=1 -race ./...
```

The server fails to start if it cannot find exactly one archive. On SIGINT/SIGTERM it reports `/readyz` 503 while still
serving for `-shutdown-delay` (5 s), then closes live streams, closes the listener and drains in-flight requests for up
to `-shutdown-timeout` (10 s); a second signal exits immediately. If draining exceeds the timeout, remaining connections
are closed (their requests may fail) and the process exits 1, as it does for any startup or serve error. There is no
global write timeout, so large archive range downloads are not cut off. Behind a proxy, set `-public-url` so TileJSON
does not build tile URLs from the request's Host header.

With live transport enabled, the HTTP server starts immediately and observes vehicle movement and car parks in the
background. The map, layers, config and `/healthz` remain available during observation. `/readyz` and the vehicles
endpoint return 503 with `Cache-Control: no-store` until two fresh position snapshots have been observed, about 13–14
seconds plus upstream response time. Transport requests return immediately rather than waiting past the client's
timeout. The first successful vehicles response can carry movement directions without relying on the page's history.
Vehicles that remain stationary or appear only in the second snapshot still have no known direction.

An upstream failure is logged and retried in the background; it cannot block the HTTP listener. A failed refresh is
retried after 13 s, so after a failure readiness can take up to about 36 s from the upstream recovering, plus response
times. Startup readiness stays 503 until observation succeeds. After that, an upstream outage uses the usual
stale/expiry behavior without changing readiness. `-live-transport=false` skips observation and starts ready, with the
vehicles endpoint always unavailable and the live stream containing no live parts.

### Redeployment

Keep the current instance serving while starting its replacement on another `-listen` port, with a separate release
directory passed through `-dir`. Build the binary and artifact before starting the replacement; keep the previous
release intact for rollback and existing archive requests.

1. Start the replacement while the current instance remains the proxy's upstream.
2. Wait for the replacement's `/readyz` to return 200. An open port or `/healthz` 200 is not sufficient: directions may
   still be unknown. If readiness fails or times out, leave traffic on the current instance.
3. Switch the reverse proxy to the replacement using its graceful configuration reload.
4. Send SIGTERM to the old instance and allow its configured shutdown delay and request drain to complete. Account for
   long archive downloads when choosing `-shutdown-timeout`.

This overlaps observation with normal service. A stop-then-start deployment still has a process replacement gap;
readiness alone does not keep an old instance running. The repository does not provision a backend reverse proxy or
process manager, so that switchover belongs to the hosting setup.

## HTTP interface

The table below describes the Go server. The Encore gateway separately exposes the live report, stream and live test
page at its own URL; see the [live backend runbook](../../docs/runbooks/live-backend.md).

| Path                                                 | Response                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/layers`                                 | TileJSON 3.0.0 (cached 5 min): absolute tile URL template for the current release, zooms, bounds, center, `vector_layers` for every published layer from the archive metadata                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET /api/v1/layers/{release}/tiles/{z}/{x}/{y}.mvt` | Mapbox vector tile. `{release}` is the content-addressed archive name without `.pmtiles`, so tiles are cached as immutable and a new data release changes every URL; an old release returns 404 (clients holding a TileJSON cached before a deploy may see 404s for up to its 5 minutes). Layers endpoints accept GET and HEAD; other methods get 405. Gzip as stored when the client accepts it, otherwise decompressed. 204 for an empty tile in range, 404 outside the archive's zooms or grid, 400 for malformed paths (including leading zeros), ETag/304 support                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET /api/v1/transport/vehicles`                     | Live ePodgorica positions in the [vehicles contract](../../packages/contracts/vehicles.schema.json). The client fetches the fixed upstream with an 8 s timeout and a 512000-byte body cap; non-2xx and non-array responses are rejected, and feeds are limited to 2000 rows. The server normalizes data and maintains a 13 s cache and 60 s stale window, returning CORS/cache headers and a 503 body when unavailable. It observes movement in the background, returning 503 until initial observation completes, then checks each upstream about every 13–14 s even without viewers; GeoJSON, Connect and live-stream viewers share those checks (at most one request per source per 13 s, including during an outage; failed refreshes are retried after 13 s). Refresh failures are logged on the first failure, then at most once per minute with a count; recovery is also logged. Vehicles seen moving between checks carry `bearing` and `heading: "movement"` ([direction rules](../../docs/ui-ux/features/transport.md#direction)). With `-live-transport=false` it always answers 503 "temporarily unavailable" |
| `POST /cgmap.live.v1.LiveService/Watch`              | ConnectRPC server stream of complete current states (`LiveState` in the [live contract](../../packages/contracts/proto/cgmap/live/v1/live.proto)), sent on connect, after each shared upstream check, and when either part expires. Vehicle and car-park parts expire independently; an unavailable part is omitted. With `-live-transport=false`, connections receive an empty state and no upstream requests are made. At most 1,000 viewers; the next one gets `resource_exhausted`. `SubmitReport` answers `unimplemented` here: only Encore takes reports                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET /live`                                          | Live test page; not part of the Web app. Loads the published preview map and displays the same-host live stream                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET /config.json`                                   | `{"api":"server"}`, no-store: makes the web app use these APIs instead of the artifact's static `config.json` (mock mode)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET /healthz`, `GET /readyz`                        | Liveness (available during observation); readiness (503 during initial transport observation and once shutdown starts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| anything else under `/api`                           | JSON 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| everything else                                      | Files from `-dir`, with the static hosting headers (range requests for the archive)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

If the Web app was opened on the same address in this browser, its service worker answers `/live` instead; open `/live`
in a private window.

Inspect the stream with curl; each message is a 5-byte Connect envelope and protobuf JSON:

```sh
printf '\0\0\0\0\2{}' | curl -sN -X POST -H 'Content-Type: application/connect+json' --data-binary @- \
  http://127.0.0.1:8080/cgmap.live.v1.LiveService/Watch
```

## Protobuf transport API

`cgmap.transport.v1.TransportService/ListVehicles` is the read-only ConnectRPC API. Its definition comes from this
commit's shared contracts ([source](../../packages/contracts/proto/cgmap/transport/v1/transport.proto)); generated Go
types, handler registration and clients live in `gen/`. A release checks those bindings against the exact pinned
contracts package. ConnectRPC replaces hand-written RPC routing and serialization. It uses Go's HTTP server alongside
the map's existing tile, asset and health handlers.

Requests use the Connect, gRPC or gRPC-Web protocol at `/cgmap.transport.v1.TransportService/ListVehicles`. Connect
supports binary protobuf and protobuf JSON. The listener accepts HTTP/1.1 and cleartext HTTP/2; behind a proxy,
configure its upstream protocol accordingly. The endpoint is same-origin with the map. Browser integration is deferred;
the existing `/api/v1/transport/vehicles` GeoJSON endpoint remains compatible and reads the same cache, direction
history and startup state. Neither interface triggers a separate upstream polling loop.

The response contains route, WGS84 longitude/latitude, optional movement direction, server check time, stale flag and
source URL. Direction is a message with presence: absent means unknown; a present `bearing_degrees: 0` means north.
There is no invented vehicle ID or GPS timestamp. During observation or after expiry, RPC callers receive `unavailable`;
within the stale window they receive the existing snapshot with `stale: true`. RPC responses use
`Cache-Control: no-store`. The Go server does not persist live data; the Encore service keeps the latest shared live
state in Redis so instances share the same vehicle identities and directions.

### Regenerate bindings

Install Buf CLI 1.75.0 and use the backend module's pinned generators (ConnectRPC 2.0.2 and protobuf Go 1.36.11). Dev
generation reads the proto from this commit; `generate-check` and releases read the exact `@ivanov-gv/map-contracts` pin
installed at the repository root:

```sh
make setup                                        # installs the pin used by the commands below
make -C services/backend generate                 # this commit's proto; MAP_CONTRACTS_ROOT overrides it
make -C services/backend generate-check           # compares committed bindings with the pin
make -C services/backend generate-release         # writes gen/ from the pin; refuses another root
make -C services/backend build-release            # generate-check, then build the server
```

Run these from the repository root. `tools/contracts-root.sh` is the only resolver: it rejects an empty override, and a
release refuses any override, including an empty one. `generate` lints this commit's proto and writes `gen/`;
`generate-check` generates into a temporary directory and compares it with the committed bindings. Regular `check` and
CI compile the committed bindings without calling `generate-check`; run it (or `build-release`) after a contracts pin
bump when that comparison is wanted. Do not edit generated files. Regular Go builds and tests consume those bindings and
need neither Buf nor raw geography; they still need no npm. The explicit ConnectRPC dependency follows the requirement
for a protobuf-defined server API; its Go 1.26 minimum is also the module's minimum.

### Regenerate routes

Run `make -C services/backend generate-routes MAP_DATA_PACKAGE=../../platform/node_modules/@ivanov-gv/map-data` from the
repository root and commit the new `gen/routes/routes.go`. The generator refuses the repository development package. Map
data stores the stops of a line, not the way between them, so the generator finds that way along the streets, in the
driving direction; where no street connects two stops, the route stays a straight line. `generate-routes-check` takes
the same package and fails when the committed routes are outdated. CI does not run it, so run it after a map-data pin
bump. Map data's `PROVENANCE.md` identifies OpenStreetMap (ODbL) and ePodgorica as its sources.

## Layout

- `cmd/server`: flags and graceful shutdown (`main.go`), wiring and routes (`app.go`).
- `cmd/watcher`: polls ePodgorica and submits live reports to the Encore service.
- `encore/`: Encore service that accepts reports and serves viewers from shared Redis state
  ([ADR 0055](../../docs/decisions/0055-the-encore-part-is-its-own-module.md)).
- `cmd/map-changes`: flags in `main.go`, orchestration in `app.go`, and versioned change-file JSON mapping.
- `cmd/generate-routes`: writes the bus routes into `gen/routes` from a published map-data package.
- `internal/server/web`: static files, web config, health checks and the API 404.
- `internal/service/vehicles`: the live vehicle domain, with no HTTP or wire formats. `Feed` caches normalized snapshots
  and `Observer` keeps it refreshed and gates it until movement is known. `IdentityTracker` gives each bus a stable id
  and direction, mirroring apps/web/src/transport/vehicle-direction.js; `MovementTracker` adds its second-by-second
  positions along the route. The direction test reads a `testdata/` copy of the pinned fixture; `tests/` checks that
  copy byte-for-byte against the pinned contracts package. Data comes from a `vehicles.Source`.
- `internal/model/movement`: saved tracker state and published bus movements, without logic.
- `internal/service/routes`: places a bus on its route and follows the route between two reports.
- `internal/service/streetpaths`: finds the way along the streets between the stops of a route; only the generator uses
  it.
- `internal/utils/geomath`: distances, directions and offsets between positions.
- `internal/utils/region`: the region limits of the contracts, shared by buses and car parks.
- `internal/model/carpark`: provider-independent car park reports, counts and trust results shared by the client and
  service.
- `internal/service/carparks`: decides whether a report is recent and reliable enough to share; stale reports or reports
  older than 60 seconds are not trusted. Leaves out an unusable name or a position outside the region before the report
  is saved.
- `internal/model/live`: raw vehicle rows, reports, the saved live state and the snapshot viewers may trust, without
  logic.
- `internal/service/live`: `Service` applies reports to the state and decides what viewers may trust; a refused report
  is logged with its reason. `Collector` asks for buses and car parks without one delaying the other. `Broadcaster`
  sends each snapshot to every viewer.
- `internal/model/mapchange`: pure tile-hash and tile-change data shared by the command and service.
- `internal/service/mapchanges`: compares decompressed tile contents between two archives by coordinate.
- `internal/client/epodgorica`: the live `vehicles.Source` and car park reader (fixed upstreams, no credentials, rejects
  non-2xx and non-array responses, refuses redirects, caps the body at 512000 bytes). Provider response types stay here
  and are mapped into internal models. `vehicles.Unavailable` replaces it when live transport is off. The Go server does
  not persist positions; the Encore service keeps its latest shared state in Redis. Tests use local fakes, never the
  upstream.
- `internal/client/pmtiles`: read-only PMTiles v3 reader (header, metadata, tiles, leaf directories, gzip).
  `pmtilestest` builds synthetic archives for tests.
- `internal/server/transport`: publishes snapshots as the ConnectRPC API and the GeoJSON compatibility endpoint,
  including their protobuf and GeoJSON mapping.
- `internal/server/live`: the `LiveService` handlers: maps snapshots to `LiveState` for `Watch` viewers and reports from
  `SubmitReport` to models; counts both through a `Recorder`.
- `internal/storage/livestate`: the stored records of the live state and their mappers to and from the models.
- `internal/server/layers`: the layers API on top of the reader.

See [ADR 0055](../../docs/decisions/0055-the-encore-part-is-its-own-module.md) for the module boundary and the
[live backend runbook](../../docs/runbooks/live-backend.md) for deployment and home-watcher setup.

A service never imports a server package.

## Map changes

`cmd/map-changes` compares the newest PMTiles archive with the release before it and writes one JSON file:

```sh
go run ./cmd/map-changes -previous montenegro-0000000000000001.pmtiles \
  -newest montenegro-0000000000000002.pmtiles -output ./changes
```

The file is named `<previous archive name>.json` and contains:

```json
{"version":1,"from":"montenegro-0000000000000001","to":"montenegro-0000000000000002","changed":["z/x/y"],"removed":["z/x/y"]}
```

`changed` lists tiles whose decompressed content differs or that are new in the newest archive. `removed` lists tiles
present only in the previous archive. Both lists are always arrays in tile ID order. When more than half of the newest
archive's tiles changed, the command writes no file and removes a stale file for that release: a release without a file
means everything may have changed.

The command fails when both archives are the same release, or when their tiles are compressed in different ways or in a
way other than gzip.

Each release adds one file and earlier files stay as they are, unless a release is published again: its file is then
written anew. A map that is several releases behind follows the chain: it reads the file of its own release, then the
file of the release named in `to`, until it reaches the newest one. If a file in the chain is missing, the whole map is
loaded again.

Publishing these files to GitHub Pages is not wired yet.

Future listing, editing/moderation, authentication, and online search capabilities belong here as concrete requirements
arrive. Public formats go in [contracts](../../packages/contracts/README.md). Do not add empty services.
