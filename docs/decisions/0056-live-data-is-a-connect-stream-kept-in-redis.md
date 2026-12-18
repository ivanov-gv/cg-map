# 0056: Live data is a Connect stream, kept in Redis

## Status

Accepted.

## Context

The owner asked on 17 December 2026 for a ConnectRPC stream instead of the raw WebSocket of
[ADR 0054](0054-live-data-is-a-stream-of-complete-states.md), for handlers, service and storage as separate parts with
their own types, and asked whether Postgres ([ADR 0055](0055-the-encore-part-is-its-own-module.md)) is needed for data
that is useless after 60 seconds.

A test on the `staging` environment (#854) showed:

- A Connect server stream passes Encore's gateway and Cloudflare message by message. The gateway ends every stream after
  5 minutes without Connect's end message, as it did with the WebSocket.
- Encore's Redis works on the free plan, also its channels, and so do Encore's metrics.
- `encore run` provides Postgres and Redis on a developer machine without Docker.

## Decision

- `packages/contracts/proto/cgmap/live/v1/live.proto` is the only format of live data. `Watch` is a server stream of
  complete states; `SubmitReport` is the home server's report with its secret. The JSON schema is gone.
- The code has three parts. Handlers (`internal/server/live`, `internal/client/liveservice`) use the generated proto
  types; storage (`internal/storage/livestate`) has its own records; the service (`internal/service/live`) uses only the
  models in `internal/model`, which carry no JSON. Mappers between them only map.
- One Connect interceptor checks the report secret before the body is read and logs refused reports. Every report is
  counted by its outcome.
- Encore keeps the live state in Redis, in two keys: the state and its version. A save is a compare-and-set in a Lua
  script, so two instances never overwrite each other's state. After a save the instance publishes the version on a
  Redis channel; every instance reloads and sends the new state to its viewers at once, and also every 15 seconds in
  case a channel message was lost.
- Encore's Pub/Sub is not used for this: one subscription gives each message to one instance only. It is the tool for a
  later consumer that must see every state once, for example a counter of bus trips.
- The home server stays the only reader of ePodgorica. An Encore worker could ask ePodgorica itself and write to Redis,
  but Encore's fair use rules list scrapers, and the owner kept the home server (17 December 2026).
- Encore records separate metrics for the home server's reports and the apps' streams.

## Consequences

- Clients reconnect whenever a stream ends; the gateway ends each one after 5 minutes.
- A Redis restart without its saved data loses the bus identities once; data older than 60 seconds is useless anyway.
  The first save after it takes Redis's clock in milliseconds as its version, so it is above every version an instance
  has seen and viewers get it at once.
- A save gives up after 5 conflicting tries, where PostgreSQL's row lock waited. One home server sends a report every 13
  seconds, so conflicts are rare; a report that gives up is logged and the next one replaces it.
- The tests need a real Redis server: a local binary through `REDIS_SERVER`, or Docker in CI. `encore test` gives an
  in-memory Redis without `CLIENT KILL`, which lost one compare-and-set write in ten runs; it is not used. Outcome
  (#859, 2026-12-18): `encore test` (and Encore Cloud's build) runs the tests that need no Redis, while the Redis tests
  carry the `realredis` build tag and need `make -C services/backend/encore test`.
- protojson leaves out zero values: a client reads a missing `freeSpots` as 0 and a missing list as empty.
