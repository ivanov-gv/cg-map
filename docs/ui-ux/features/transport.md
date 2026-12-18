# Live Podgorica transport

Serves [US-05](../user-stories/user-stories.md), [US-06](../user-stories/user-stories.md), and
[US-09](../user-stories/user-stories.md): let a person inspect a stop, optionally see reported bus activity, and use a
stop as a deliberate journey endpoint without implying live arrival predictions. The separate offline behavior preserves
the stop capability while being honest that live positions require a connection.

## Product behavior

The optional Transport toggle shows selectable stops and live buses without replacing the map. Each bus is a blue circle
labeled with its line; a yellow triangle appears only when the stream provides a direction. Positions interpolate
between stream samples and buses disappear when their data expires. No transport status text is shown. It works with
street and satellite views.

Live positions require a connection and are never placed in offline manifests, Cache Storage, or OPFS. Going offline or
hiding the page pauses live updates and clears bus positions; turning Transport off hides stops and buses and clears
positions. The basemap data mode is independent of the live transport connection (see
[Web data modes](../../../apps/web/README.md#data-modes)).

## Live stream

Web reads `cgmap.live.v1.LiveService/Watch`, a backend ConnectRPC stream of complete current states. Each new message
replaces the previous state rather than describing a delta. The app interpolates bus positions between samples and
removes them at the vehicle data's trust deadline. The stream is shared with the backend's live-data service and does
not create a separate source of bus data ([ADR 0054](../../decisions/0054-live-data-is-a-stream-of-complete-states.md)).
The live source is [ePodgorica](https://epodgorica.me/javniprevoz/mapa).

## Bus stops

Transport also shows 719 official stops from a reviewed ePodgorica snapshot retrieved 18 October 2026. Hollow blue
circles appear at zoom 13; names appear at zoom 16. Tap a stop for its name, source ID, snapshot date, and From/To
actions. Stops remain visible offline and while live vehicle updates are unavailable; disabling Transport hides both
layers and closes stop details.

The snapshot is data/sources/transport-stops.geojson with its own provenance JSON, source URL, count, byte size, and
SHA-256. It is copied into the web artifact and offline shell; vehicle positions remain excluded. To refresh
deliberately, fetch /api/gtfs/stops/all, preserve stopId/name/longitude/latitude, validate unique IDs and coordinates,
and update provenance/date UI. GitHub's checks and browser acceptance gate the merge; the pre-push hook checks the
pushed folders, with no browser suites and `make check` as the fail-safe, while browser runs are optional for iterating:
[the rule](../../../.github/TESTING.md). This refresh does not require rebuilding the basemap archive. Stop details do
not imply live arrival predictions.

The Transport panel puts its live-source and stop-snapshot explanation under Source and details, leaving room to select
route endpoints on smaller screens.
