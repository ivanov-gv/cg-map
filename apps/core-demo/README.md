# Map core concept app

An intentionally small app importing only the public map-core entry. One map and a grid of controls expose camera and
teardown, satellite, published POI levels, relative projection, replaceable GeoJSON, hit testing and selection. It uses
real local map assets; no editor or public-app code is imported.

Run `make -C apps/core-demo dev` then open the printed local URL. The standalone artifact is `dist/core-demo`; it works
at root or under a URL prefix. `make verify PKG=apps/core-demo` builds and checks it, and `make -C apps/core-demo e2e`
runs the journeys in e2e/ on desktop and mobile. Unit tests sit beside the src/ and tools/ files they check; pinned
core, data and contract helpers and their tests stay in tests/ because platform's pin checks name that folder. Lint uses
this app's own `eslint.config.mjs`, so its source, tools, unit tests, journeys and config are checked from this folder.

## Build inputs

All builds and tests use the app-owned [canonical fixture](tests/fixtures/canonical/README.md) for the archive and
catalog. The fixture keeps CI independent of Data HEAD while core and demo migrate together. Core, visibility policy,
thresholds and satellite assets still come from the selected roots; verification targets use the declared pins. A
`build-release` refuses the synthetic fixture until a reviewed canonical release is available. The real-archive preview
is separate work in #714.

Use the street/overview buttons to compare POI thresholds; select the green overlay, shift its point by 20 screen
pixels, replace it with a polygon, toggle it, switch it to the Editable state, then recreate the map. Errors and stalled
startup remain visible. This app has no service worker, search, live transport, source editing or export. Its purpose is
to keep shared features independently visible and reviewable, not to be another product interface.

The POI visibility card resolves two canonical samples with stored icon placements: one follows the museum role's policy
rule and one has a `visibilityOverride`. The card shows their level and threshold; each button moves to its sample.
Fixture placements visible in the initial archive tiles are joined to catalog owners. Selecting a marker or building
outline shows its canonical entity ID. The demo does not claim to enumerate placements outside those tiles. If the
policy cannot load, the card reports `Zoom bands unavailable` beside the page error.

Add a simple control here whenever core gains a capability. Assets retain their single source in packages/map-core and
data; the build copies them into separate artifacts. See [map-core](../../packages/map-core/README.md).

The default preview uses a separate deterministic port/origin from the public app, preserving its existing service
worker and offline caches. A deployed viewer also needs its own origin or a path outside the public worker scope.
