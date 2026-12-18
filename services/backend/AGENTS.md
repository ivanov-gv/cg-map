# Backend module

Read [README.md](README.md). Run Go commands from services/backend or use make check-go at the repository root. This
module must remain independently buildable without raw geography, and its regular checks need no npm. Dev binding
generation reads this commit; `generate-check`, `generate-release` and `build-release` resolve the pinned contracts
package installed by `make setup` and refuse another root. The server serves an explicitly selected artifact directory
and the PMTiles archive inside it (or one passed with -archive); it does not embed web source. The vehicles endpoint
keeps services/transit-relay's normalization, cache and headers, except that a failed refresh is not retried for 13 s
(the relay retries on the next request), plus the optional movement `bearing`/`heading` the relay does not produce. Keep
identity_tracker.go in step with apps/web/src/transport/vehicle-direction.js; the browser reads the pinned fixture and
the Go test reads a local copy that `tests/` verifies byte-for-byte against that pin. Go also remembers a bus missing
from a report for 60 s; the browser does not. Tests never call the live upstream.

Transport RPCs use ConnectRPC v2 and the versioned protobuf from the shared contracts. Keep protocol mapping in
internal/server/transport; both request APIs read the same `vehicles.Observer` until browser migration. The Connect live
stream `LiveService/Watch` is fed by `live.Collector` and mapped in internal/server/live; storage records and their
mappers live in internal/storage. Generated bindings in gen/ are committed: use `make -C services/backend generate` and
`generate-check` from the root (Buf 1.75.0); never edit them manually. `tools/contracts-root.sh` owns contract
resolution: dev generation reads this commit, while checks, `generate-release` and `build-release` read the exact
installed pin and refuse another root. Regular Go checks need no installed package. `gen/routes` is not a binding:
`generate-routes` writes it from a published map-data package, and `generate-routes-check` finds outdated routes; run
both after a map-data pin bump. `tools/lint/rules.go` holds the module's own lint rules. The module pins the Go
toolchain and generator dependencies. Test RPCs through the generated client and Connect transport, including message
presence for unknown versus northbound directions.

`encore/` is a module of its own with a newer Go version; `make check` covers it too. `encore test` (and Encore Cloud's
build) runs the tests that need no Redis. The Redis tests (`-tags realredis`) need
`make -C services/backend/encore test`: it starts a temporary `redis-server` (`REDIS_SERVER` names it when it is not on
`PATH`; CI uses Docker) and gives the Encore SDK its configuration, as `encore test`'s in-memory Redis lacks
`CLIENT KILL` and lost a compare-and-set write in a test. A plain `go test` there is refused: it needs `encore test` or
the Redis configuration. Only code that needs the Encore SDK belongs in `encore/`; the live state and its rules stay in
`internal/service/live`.
