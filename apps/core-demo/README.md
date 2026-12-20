# Map core concept app

An intentionally small app importing only the public map-core entry. One map and a grid of controls expose camera and
teardown, satellite, published POI levels, relative projection, replaceable GeoJSON, hit testing and selection. It uses
real local map assets; no editor or public-app code is imported. MapLibre GL JS runs from its local ESM bridge and
worker assets, copied with the rest of map-core's `vendor/` files.

Run `make -C apps/core-demo dev` then open the printed local URL. The standalone artifact is `dist/core-demo`; it works
at root or under a URL prefix. `make verify PKG=apps/core-demo` builds and checks it, and `make -C apps/core-demo e2e`
runs the journeys in e2e/ on desktop and mobile. Unit tests sit beside the src/ and tools/ files they check; pinned
core, data and contract helpers and their tests stay in tests/ because platform's pin checks name that folder. Lint uses
this app's own `eslint.config.mjs`, so its source, tools, unit tests, journeys and config are checked from this folder.

## Build inputs

By default, every build uses the exact map-core, map-data and map-contracts versions pinned in `package.json`. The plain
build is the owner-approved preview; `dev`, verification, browser tests and the Pages artifact use the same
package-backed inputs. A local `MAP_*_ROOT` override can select a staged package for comparison; production and Pages
use the manifest pins. There is no synthetic archive, separate preview command or release-build refusal. A producer
change appears here only after its package is released and this app's pin is updated; an unreleased package preview uses
its published `0.0.0-dev.<commit>` version.

```sh
make -C apps/core-demo build
diff -qr dist/core-demo .build/approved-site
(cd dist/core-demo && sha256sum -c ../../.build/approved-site.SHA256SUMS)
```

After the approved site is merged, compare the build with `.build/approved-site/`; the checksum manifest detects changed
or missing approved files.

Use the street/overview buttons to compare POI thresholds; select the green overlay, shift its point by 20 screen
pixels, replace it with a polygon, toggle it, switch it to the Editable state, then recreate the map. Errors and stalled
startup remain visible. This app has no service worker, search, live transport, source editing or export. Its purpose is
to keep shared features independently visible and reviewable, not to be another product interface.

The POI visibility card uses two small in-app examples to show a kind rule and a `visibilityOverride`; the browser
journey also selects a real catalog POI and checks its ring from zoom 0 through 22. The demo installs every catalog
entity that has an `iconPoint`; placements are stored in the catalog, not derived from tile layers. Selecting a marker,
building, street, water area, or bridge shows the canonical owner's name and ID, with a map highlight; an unnamed owner
shows its ID alone. Selecting the concept overlay clears that entity highlight, so the map displays one selection at a
time. A river area resolves to its river owner, so tapping the area or an uncovered line segment shows the same river.
The browser journey uses real IDs from the pinned catalog and verifies that the bridge deck wins over its road, a
building wins over Njegošev park, and the Morača highlights as one body of water. If the policy cannot load, the card
reports `Zoom bands unavailable` beside the page error. Selected rivers draw their line casing directly below opaque
water, so only uncovered line segments show.

Add a simple control here whenever core gains a capability. Assets retain their single source in packages/map-core and
data; the build copies them into separate artifacts. See [map-core](../../packages/map-core/README.md).

The default preview uses a separate deterministic port/origin from the public app, preserving its existing service
worker and offline caches. A deployed viewer also needs its own origin or a path outside the public worker scope.
