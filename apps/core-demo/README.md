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

Ordinary builds and tests use the app-owned [canonical fixture](tests/fixtures/canonical/README.md) for the archive and
catalog. The fixture keeps CI independent of Data HEAD while core and demo migrate together. Core, visibility policy,
thresholds and satellite assets still come from the selected roots; verification targets use the declared pins. A
`build-release` refuses the synthetic fixture until a reviewed canonical release is available.

For owner review, not CI or release, build an explicit real-archive preview:

```sh
make -C apps/core-demo preview CANONICAL_ARCHIVE=/path/to/archive CANONICAL_BUNDLE=/path/to/bundle
```

The archive must be the output of Data's canonical archive candidate build; the bundle must contain the same canonical
document bytes, either as a bundle or a candidate stage with `stage-report.json`. Data validates the bundle and binds
its document hashes to the archive before copying it. This establishes consistency, not release approval. The command
prints a local range-capable server command. The output defaults to `.build/core-demo-previews/current`; set `OUTPUT` to
another directory under `.build/core-demo-previews/` (relative paths are resolved from `apps/core-demo`). Preview inputs
are required together and cannot be used by release builds. The output never replaces the fixture build in
`dist/core-demo`.

Use the street/overview buttons to compare POI thresholds; select the green overlay, shift its point by 20 screen
pixels, replace it with a polygon, toggle it, switch it to the Editable state, then recreate the map. Errors and stalled
startup remain visible. This app has no service worker, search, live transport, source editing or export. Its purpose is
to keep shared features independently visible and reviewable, not to be another product interface.

The POI visibility card resolves two canonical samples with stored icon placements: one follows the museum role's policy
rule and one has a `visibilityOverride`. The card shows their level and threshold; each button moves to its sample.
Selecting a marker, building, street, water body, or green area shows the canonical owner's name and ID, with a map
highlight; an unnamed owner shows its ID alone. Selecting the concept overlay clears that entity highlight, so the map
displays one selection at a time. A river area resolves to its river owner, so tapping the area or line shows the same
river. The demo installs every catalog entity that has an `iconPoint`; placements are stored in the catalog, not derived
from tile layers. If the policy cannot load, the card reports `Zoom bands unavailable` beside the page error. Selected
POI markers keep exactly one ring at every zoom, including below the icon's visibility threshold. Selected rivers draw
their line casing directly below opaque water, so only uncovered line segments show. The fixture has no bridge deck;
bridge selection is verified on the real-archive preview, while the journey checks that bridge deck layers are
selectable.

Add a simple control here whenever core gains a capability. Assets retain their single source in packages/map-core and
data; the build copies them into separate artifacts. See [map-core](../../packages/map-core/README.md).

The default preview uses a separate deterministic port/origin from the public app, preserving its existing service
worker and offline caches. A deployed viewer also needs its own origin or a path outside the public worker scope.
