# 0054: Live data is a stream of complete states

## Status

Accepted. Its WebSocket is replaced by a ConnectRPC stream in
[ADR 0056](0056-live-data-is-a-connect-stream-kept-in-redis.md); a viewer still gets complete states.

## Context

The wiki page [Backend](https://github.com/ivanov-gv/cg-map/wiki/Backend) asks for one backend that asks ePodgorica once
for everyone, works out where every bus is for each second, and sends every change by itself. Old data must disappear
after 60 seconds, also when the connection is lost. Until now each browser asked for a list of buses and worked out the
movement itself.

## Decision

- The backend sends live data over a WebSocket. The format is `packages/contracts/live.schema.json`.
- One message is the whole current state. It replaces the one before it. There are no messages that say only what
  changed.
- The buses and the car parks are asked at the same time, and each answer gives a message when it arrives, so a slow one
  does not delay the other. The message holds the position and direction of every bus for each second since the report
  before it. The backend does not send a message every second.
- A part that cannot be trusted is left out. Each part says until when it can be trusted, and the app removes it then.
- The message carries the server's time, so the app does not depend on the clock of the device.
- The state is plain data, and the step from one state to the next is a pure function in `internal/service/live`. The Go
  server keeps the state in memory. A host that can restart at any time can keep it in a database.

## Consequences

- An app that connects, or comes back, needs only one message. A lost message needs no repair.
- Buses are drawn one report late, about 13 seconds, because the way between two reports is known only when the second
  one arrives.
- Each message repeats what did not change. A change-only format can come later as a new version if the size matters.
- The GeoJSON endpoint, the Connect API and the movement code in the browser stay until Web reads the stream.
