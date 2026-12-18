# 0055: The Encore part is its own module

## Status

Accepted. Its PostgreSQL storage is replaced by Redis in
[ADR 0056](0056-live-data-is-a-connect-stream-kept-in-redis.md).

## Context

The wiki page [Backend](https://github.com/ivanov-gv/cg-map/wiki/Backend) puts the live data on Encore's free plan.
Encore's Go SDK needs Go 1.27 and a C library, and its database and secrets work only when Encore, or a configuration
file in its format, provides them. The Go server in `cmd/server` needs none of this. Encore's free limits are measured
in #837, where one number is still missing, so the host may still change.

## Decision

- `services/backend/encore` is a Go module of its own. It is the only place that uses the Encore SDK.
- It holds only what depends on Encore: the start of the service, the database and the secret. Everything else is in
  `services/backend/internal`, and `cmd/server` runs the same code without Encore.
- It never asks ePodgorica. Only the home server does; Encore is a public API that gives out what the home server sent.
  So without the home server there is no live data after 60 seconds.
- One row in Postgres holds the live state. An instance changes it only while it holds the lock on this row, so all
  instances give out the same buses.
- The home server sends the buses and the car parks in one report, to make one request of it. A slow answer can hold up
  the other one, for 8 seconds at most. The Go server sends them separately (ADR 0054).
- Its tests use a temporary Postgres and Encore's configuration file. They need no Encore account and no Encore CLI.

## Consequences

- Moving to another host means a new small folder like this one, not a change of the backend.
- Two modules have their own dependencies to update, and the Encore one needs a newer Go version.
- A change of the Go server's code can break the Encore module, so the backend's check runs both.
