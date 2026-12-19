# Live Podgorica transport

Serves [US-05](../user-stories/user-stories.md), [US-06](../user-stories/user-stories.md), and
[US-09](../user-stories/user-stories.md): let a person inspect a stop, optionally see reported bus activity, and use a
stop as a deliberate journey endpoint without implying live arrival predictions. The separate offline behavior preserves
the stop capability while being honest that live positions require a connection.

## Product behavior

The optional Transport toggle shows selectable stops and live buses without replacing the map. Each bus is a blue circle
labeled with its line; a yellow triangle appears only when the stream provides a direction. Positions interpolate
between stream samples and buses disappear when their data expires. No transport status text is shown. This is a
deliberate exception to the
[loading, stale and offline state rule](../../../docs/engineering/ui.md#interaction-and-accessibility): the owner
decided that Transport shows only the buses. It works with street and satellite views.

With Transport on, car parks with live counts keep both their P marker and counter visible at every zoom, regardless of
other POI collisions. Parks without live counts use regular POI visibility. Counts appear as white text inside a fitted
green or red pill at the marker's upper right.

Tapping a bus selects it with a red ring and draws its known line in that line's colour, following each variant's street
path when present and falling back to stop-to-stop geometry otherwise; the line's stops are emphasized. Bus cards
identify complete street-path routes as OpenStreetMap routing, while mixed or stop-to-stop routes retain the
stop-to-stop source text. A stop card shows the street-path source only when every displayed route variant has a path.
Other buses, stops and car-park badges dim to 33% but remain tappable; map-core place layers are unchanged. Route
endpoints keep first priority, then a bus wins over a nearby stop inside a 40 × 40 px tap target. The card shows the
line, its directions and this bus's heading when known, without From/To actions. If the live line has no matching route,
its buses remain emphasized and the card says “Route not known”. Closing the card or selecting anything else clears the
emphasis. A stop directly under the tap wins over a car-park badge; otherwise a badge opens its canonical place card
before the enlarged stop target is considered. If a place has no recorded name, its category label is the card title; an
unnamed car park, for example, is titled “Parking”.

Counts on bus and stop cards include every bus reported for each line in the complete live stream, not only buses in the
visible map area. If the selected bus is no longer reported, its card says “This bus is no longer reported” and its
selection ring disappears while its line remains drawn. The message and ring return if the bus is reported again.

Both directions of a line share a drawn path where they run along the same road within about 25 m; they separate where
they take different streets. Selected route variants that follow the same road share a strand, while different roads
remain separate; distinct selected lines use side-by-side strands. Repeated route numbers follow the line, stay upright
in its colour, and share label positions evenly across selected lines. Strands spread apart only from zoom 15, and their
bundle stays within about 30 px. Labels do not overlap. Stop-card line chips remain separate toggle buttons.

Selected lines stay stacked through zoom 14 and then spread apart; their strokes grow with zoom and the white casing
scales proportionally. North-south bearing wiggles keep one drawing direction; turns switch only after a sustained
change, and short direction runs merge into an adjacent run without dropping route geometry. A lone short path remains
intact.

Live positions require a connection and are never placed in offline manifests, Cache Storage, or OPFS. Going offline or
hiding the page pauses live updates and clears bus positions; Transport off hides the normal view except for the
selected-stop preview described under Bus stops. The basemap data mode is independent of the live transport connection
(see [Web data modes](../../../apps/web/README.md#data-modes)).

## Live stream

Each new live state replaces the previous one. Positions interpolate between reports, and buses disappear when their
data expires. The live source is [ePodgorica](https://epodgorica.me/javniprevoz/mapa). The RPC method and state contract
are documented in [system architecture](../../system-architecture/architecture.md#live-transport).

## Direction

ePodgorica reports route and position; the backend derives direction from movement. It checks the upstream about every
13–14 s from startup (at most one upstream request per cache period, shared with viewer requests, including during an
outage) and follows vehicles across its checks. It adds `bearing` and `heading: "movement"` once a vehicle has moved at
least 20 m. Vehicles are matched to the previous check by route and nearest plausible position (at most 30 m/s plus 50
m). A vehicle keeps its last direction while it stands still. History resets after 60 s without checks. The live stream
carries this as `directionDegrees`. Web shows a direction triangle only when the stream provides this value; buses
without direction show no triangle.

## Hosts

When Transport is enabled, Web reads live bus positions from the backend stream, independent of the basemap data mode.
The Go server's `api/v1/transport/vehicles` endpoint and the hosted relay remain available to other clients; Web does
not call either.

## Integration

The source UI is <https://epodgorica.me/javniprevoz/mapa>. Its shipped frontend requests
<https://adminapi.prevoz.podgorica.me/api/dispatcher/vehicles/public> every 13 seconds. A direct GET from the GitHub
origin receives no allowed-origin header; the ePodgorica origin receives its own allow-origin response. Pages cannot
proxy that server-side.

services/backend (`internal/client/epodgorica`, `internal/service/vehicles`) fetches the same fixed upstream with the
relay's limits (8 s timeout, 512000-byte body, non-2xx and non-array rejection, 2000 rows) and serves the same contract,
plus movement directions. It refuses redirects and logs refresh failures (the first, then at most one per minute with a
count) and the recovery. `-live-transport=false` disables it (503, no polling). services/transit-relay implements a
fixed-upstream read-only relay with bounded fetches, duplicate filtering, a brief shared cache, CORS, and explicit
stale/expiry responses. Web reads the [live stream](#live-stream). Source details were inspected on 2026-10-18. No
login, cookies, access tokens, or private vehicle endpoints are used upstream.

## Current release status

The hosted relay remains public for other clients. Hosting identity and source version are in
[deployment.json](../../../services/transit-relay/deployment.json); its implementation and update procedure are in
[the relay README](../../../services/transit-relay/README.md).

## Bus stops

Transport also shows bus-stop places from Data's reviewed release. Hollow blue circles appear at zoom 13; names appear
at zoom 16. Outside Transport those same places appear as ordinary place symbols from zoom 16. A bus stop opens the same
transport stop card wherever it is found: tap its Transport marker, tap its place symbol, or choose its search result.
The search result stays available with Transport on, but Transport owns the stop's only map marker then, so a second
place or result symbol never appears. Toggling Transport never moves the camera. Tapping a stop marker selects it with a
7 px radius and 3 px dark-green stroke inside the red selection ring. The card lists each Podgorica line whose dated
route passes the stop, with a coloured line chip and the number of that line's buses currently on the map. A chip
toggles that line in place: the stop stays selected with its ring and card, its row remains visible, and the map
emphasizes only that line's route, stops and buses while unrelated transport features dim but stay tappable. Other chips
fade but remain clickable; selecting another switches lines, and selecting the active chip again restores all lines and
rows. These native toggle buttons expose their pressed state and action to assistive technology; Enter or Space toggles
without moving focus. Live bus counts keep updating while a line is selected, and closing the card resets the selection.
With Transport off, selecting a stop keeps its selected routes and line numbers visible and shows only live buses on its
selected lines, in their line colours and with their direction arrows; stops, car parks and buses from other lines stay
hidden. Line chips narrow the routes and buses shown. The preview updates with live reports and removes expired buses;
closing the card or selecting something else removes it. Turning Transport on restores the normal view without moving
the camera; turning it off again while this stop remains selected restores the preview. With Transport on, stop
selection behavior is unchanged. Once a line chip is toggled, card resizes leave the camera still until the card closes
or another place is selected; keyboard and window or orientation resizes still reframe, and device-class changes keep
their camera hold. A stop with no matching route says so explicitly. A stop card names its source: one from the
ePodgorica snapshot names ePodgorica, and one from OpenStreetMap names OpenStreetMap, alongside the live-position
source; cards do not imply timetables or arrival times, and keep the From/To actions. Disabling Transport hides the
normal layers and closes transport details, except for the selected-stop preview described above.

The source path and offline derivation belong in
[Web's optional transport notes](../../../apps/web/README.md#optional-transport). Live vehicle positions remain
excluded, and stop details do not imply live arrival predictions.

The Transport panel puts its live-source and stop-source explanation under Source and details, leaving room to select
route endpoints on smaller screens.

## Acceptance

| ID     | Check                                                                                           | Pass condition                                                                                                                                                             |
| ------ | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TR-A01 | Find a bus stop by search, by its place symbol with Transport off, and by its Transport marker. | Each entry opens the same transport stop card, with its lines and From/To actions                                                                                          |
| TR-A02 | Enable Transport at a bus stop while its place symbol is visible, then disable it again.        | Transport on shows the hollow blue stop marker from zoom 13 and no second place or result symbol for that stop; Transport off restores only the place symbol from zoom 16. |
| TR-A03 | Toggle Transport and satellite with a chosen stop and an unchanged camera.                      | The camera center, zoom, bearing and pitch stay unchanged across both toggles; no toggle reveals or reframes a card.                                                       |
| TR-A04 | Inspect stop cards for ePodgorica and OpenStreetMap stops.                                      | Each card names its source; both keep the unchanged live-position text and list no arrival predictions.                                                                    |
