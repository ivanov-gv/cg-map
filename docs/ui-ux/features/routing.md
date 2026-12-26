# Route planning and navigation

Serves [US-06](../user-stories/user-stories.md), [US-07](../user-stories/user-stories.md),
[US-08](../user-stories/user-stories.md), and [US-14](../user-stories/user-stories.md): preserve deliberate endpoints,
compare walking, bus and car options, and follow the chosen one with the device's position. Offline bus suggestions and
failure boundaries also support [US-11](../user-stories/user-stories.md) and [US-12](../user-stories/user-stories.md).
Times are estimates and bus routes are dated patterns, not live timetables.

## The route card

A route lives in one card that behaves like the place card ([Interface](interface.md#the-route-card)). Its head shows
the time and distance, From (A), To (B) and **Start**; below are the modes Walk, Public transport and Car, the steps,
and what the estimate does not know. There is no other route panel.

Pick From and To in any order from a place card. A To chosen first starts from the current location: the card says that
the location is being found, and asks for a starting point when there is none. Changing an endpoint or the mode cancels
the previous work at once. Closing the card clears both endpoints and the line; covering it with another panel does not.
Route errors do not affect the basemap or the endpoints. A start that is the current location is taken anew for every
destination; a start the person chose stays.

## Car and walking

Both use the FOSSGIS public OSRM service, with separate routed-car and routed-foot profiles (the API path says driving
for both; the server instance determines the actual profile). These are road/footpath routes, not straight lines.
Durations are estimates; driving has no live traffic. Endpoints are snapped to a nearby accessible road/path with
bounded search radii. The route may begin/end there instead of at the exact selected coordinate. Results are validated,
briefly cached in session memory, cancellable, and timed out after 20 seconds. Requests are serialized and spaced at
least 1.1 seconds apart within the client, including transit walking legs. Do not use this public service for
heavy/production-scale traffic; a self-hosted or contracted routing backend is the growth path.

Coordinates are sent to routing.openstreetmap.de when requesting road/foot routes; the operator logs route requests. The
UI retains attribution and provider/fix-map links. Provider policy: <https://routing.openstreetmap.de/about.html> .
Offline car/walking routing is not available; saved map browsing and endpoint selection still work. External route
responses are not stored in offline packages.

## Public transport suggestions

The city download at <https://podgorica.me/wp-content/uploads/2026/04/GTFS-v1.zip> declares an end date of 2026-06-15,
so it is deliberately not used as a current timetable.

Instead, data/tools/import-transit.py fetches current public ePodgorica routes, trips by route/day, stops by trip, and
stop coordinates. It samples distinct direction/headsign/stop-count combinations from Monday, Saturday, and Sunday.
Duplicate stop sequences are coalesced. This captures representative route patterns, not every branch, departure,
holiday, or service calendar. The snapshot is independently dated, hashed, and structurally validated.

The browser scans up to two bus boardings (direct or one transfer), using forward stop order. Access/egress walks are
initially limited to an estimated 1 km, transfers to 250 m; nearest access candidates are bounded. Approximate walks use
geographic distance with a 1.3 detour factor and 1.3 m/s speed. A five-minute boarding penalty is used to prefer fewer
boardings in search, not presented as a predicted wait. Riding durations are estimated from relative times of
representative API trips. When online, chosen walking legs are refined through the foot router where possible.
Failed/offline refinements remain explicitly approximate.

The displayed transit duration excludes waiting. The UI says to check departures. It is not a leave-now earliest-arrival
planner, and live bus dots are not used to invent arrival predictions. Offline bus suggestions work after downloading
the map, using the bundled patterns.

A bus leg is drawn along the streets the bus drives, in the line's own colour, from the boarding stop to the exit stop
only. The street path comes with the line's pattern. The planner places all stops of the pattern on that path together
and in order, because a line may use one street twice, and it prefers the pass with the stop on the right-hand side,
where buses stop in Montenegro, unless the bus could not have driven the longer way within the scheduled time. No source
publishes these shapes: they are [routed over the road network at import](../../map-data/data-structure.md), so a bus
may in reality turn around elsewhere. Without a street path, or with a stop more than 60 m away from it, the leg is a
dashed line between the stops and the card says so. Refined walking legs are solid; estimated links are dashed.

## Navigation

**Start** begins navigation along exactly the planned route; nothing else does. It works for all three modes.

- The map follows the position in the [third-person view](interface.md#ui-05-honest-state-with-minimal-interruption):
  from behind and above, tilted, turned to the direction of travel, with the position low on the free map. An arrow
  shows position and direction. The direction comes from the device with an accurate fix, or from movement larger than
  the reported uncertainty. A short stop keeps it; after a minute, or without a trustworthy direction, the position is a
  dot and the map faces along the route. The accuracy circle stays.
- The card shows the next action with its distance, and the time and distance left. The passed part of the route turns
  grey, and the part still ahead stays on top where a street is used twice. The steps list marks the current one. Bus
  legs add where to board and where to get off.
- The view stays on while the person drags, turns, tilts or zooms the map, and follows them in the view they made. When
  they look at a place further away, the map waits there with a hollow arrow on the location button, and one press on
  that button brings it back. The next press turns the view off and leaves navigation on. The
  [interface rules](interface.md#ui-05-honest-state-with-minimal-interruption) are the same without a route. The
  orientation button switches between the view and a flat map with north up.
- **Off the route.** Three accurate fixes beyond the mode's tolerance say that the person is off the route and how far;
  someone who starts away from the route is told at once. Beside a dashed line the tolerance is half its length, up to
  250 m, because the real way is unknown. The app never replaces a route by itself: **New route from here** asks for one
  with the same destination and mode, and the old route stays until it arrives. That request sends the current position
  to the routing provider.
- **Lost position.** Progress stops at the last trusted place and the card names the reason. An uncertain fix neither
  puts someone off the route nor completes it.
- **Arrival.** Two accurate fixes within 30 m of the route's end, plus their uncertainty, and past the last turn or stop
  offer **Finish**, which closes the route. When the route ends on a road away from the destination, the card says how
  far it still is. **End**, the card's close button and Back return to the plan instead, and the map gets the direction
  back that it had before.

A route in use stays in memory when the connection drops. The screen is kept on where the browser allows it. There is no
voice, no background navigation, no lane or traffic guidance, and nothing about the journey is stored. Boarding a bus is
judged from the position moving along its line, not from the bus itself.

## Refresh and ownership

Run `python data/tools/import-transit.py` from the repository root for a deliberate route-pattern refresh. The importer
reuses individual request results for at most one hour to permit resuming an interrupted import; remove
.build/transit-import to force every request to refresh. Published network/provenance files belong to data/sources and
are copied unchanged into dist/web and the offline shell. The geography archive is unchanged. See
[contracts](../../../packages/contracts/README.md) and [source provenance](../../../data/PROVENANCE.md).

In apps/web, `src/routing/` owns endpoints, provider requests, the bounded bus search, bus paths, the route's map layers
and the plan's DOM; `src/navigation/` owns progress along a finished route and its presentation; `src/location/` owns
the one position watcher, the arrow and the follow camera. No new backend deployment is required. Browser tests
intercept external providers; live road/foot smoke tests are separate.
