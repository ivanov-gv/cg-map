# Map core

ES-module runtime published as `@ivanov-gv/map-core` to GitHub Packages. The public map and source editor pin a release;
the concept demo uses this folder, so it always shows unreleased work. Import the package's public
[src/index.js](src/index.js) entry; inject MapLibre, archive transport, a container and the artifact's asset base URL.

It owns common cartography, category symbols and visibility policy, satellite imagery, map lifecycle, projection and
hit-testing helpers, and replaceable GeoJSON/selection overlays. It has no application screens, search, routes, storage,
service worker, editor modes or writes. See [architecture](../../docs/system-architecture/architecture.md).

## Cartography

`mapStyle` draws the basemap as designed on the wiki page
[UI 2.Core](https://github.com/ivanov-gv/cg-map/wiki/UI---2.Core) and the Penpot card "7 · Map primitives (Core)".
[src/basemap-palette.js](src/basemap-palette.js) holds one colour token per primitive part.
[src/drawing-order.js](src/drawing-order.js) lists the drawing groups bottom to top; every basemap layer records its
group in `metadata`, and a unit test fails when a layer is out of order. The final order is `land` → `shades` →
`canyon-walls` → `canyon-rims` → `water` → `buildings` → `meadows` → `contour-lines` → `railways` → `streets` → `trails`
→ `main-routes` → `stairways` → `bridges` → `bridge-railways` → `bridge-streets` → `bridge-trails` →
`bridge-main-routes` → `bridge-stairways` → `labels` → `points-of-interest`. Ground roads stay above railways and below
decks; roads on bridges stay above decks. Railways on bridges (bridge=yes or positive layer, not tunnel, not negative
layer) draw in the bridge-railways group, above bridge decks and alongside raised roads. Applications install points of
interest after the style; both apps place them below street labels today.

Canyon walls are nested bands offset to the right of each canyon rim. The old river-right orientation is not guaranteed
for independent canonical rims, so the bands can point away from the water and need visual review. A painted `width` is
ground metres at one constant scale, 1.1393 px/m at zoom 16, doubling at each zoom. An empty or zero width draws as 10
px at zoom 16 with the same doubling, but never thinner than 2 px for the whole wall at low zoom; a painted width
narrower than that no-width edge draws as the no-width edge. Their colour goes from lightest at the rim to darkest at
the foot, using the full depth range at 9 m or more, a shorter lighter range below, and the full range when `height` is
absent. Each outline in the `bridges` tile layer draws one grey deck for that crossing, with a dark line on its edge.
Decks sit above water, canyon, railways, ground and roads at or below ground level, including roads passing under the
bridge. Only roads whose own `bridge` tag or positive `layer` puts them on a bridge are drawn above the deck. Tunnels
stay below decks even with a positive `layer`, and a negative `layer` keeps a bridge-tagged road with ground roads; the
style has no tunnel-specific drawing. Each road kind has a ground layer and a matching `-on-bridge` layer above the
decks. An application that hit-tests roads by layer id must pass its base line-layer ids to `roadLayerIds([...])`, which
returns each id and its `-on-bridge` copy; a hardcoded list misses roads on bridges. Label layers and already-suffixed
ids fail with `Unknown road layer` rather than being added twice.

The `railways` tile layer draws platforms as light fills or narrow strokes, active tracks as a thin, soft grey bed with
fine dashed ties, and disused tracks as one faint dashed line. Their greys sit near land and minor-road casings, so
tracks stay quiet against both. Track and platform widths grow with zoom. Stations and halts use a generated rail badge
and a name label in the labels group, with the same local font as other labels; the style has no sprite, so `createMap`
installs the badge on demand. Railways sit above land use but below ground roads; a road crossing a track covers it.
Railways on bridges (bridge=yes or positive layer, not tunnel, not negative layer) draw in the bridge-railways group,
above bridge decks and ground roads, alongside raised roads. The tile layer carries `bridge`, `tunnel`, `layer` fields
like roads do, so the style has `-on-bridge` railway copies for each track and platform layer. Station names remain in
the labels group above roads.

**Breaking, unreleased cartography change:** HEAD `mapStyle` and `createMap` now expect canonical v6 owner tile layers,
not the released v5 archive. `building-labels.geojson` is no longer a style source: house numbers come from stored
`label_points` for building, entrance or address kinds, using `addr:housenumber`. Labels appear only where a placement
and number were stored. The POI installer also requires canonical input. Web and Editor retain their pinned releases;
local HEAD-core builds and the HEAD-based Pages build need coordination with a v6 archive. The pre-v1 minor version bump
is deferred to the final API step.

The `surface` owner supplies the land fill, sea and inland-water polygons, and waterway lines. `green_areas` supplies
green and protected polygons, destination meadows, and stored shades. Filters select geometry and kinds explicitly, so
land is not water, protected areas stay transparent and hit-testable, and shade does not become ordinary green. As
before, map-core does not draw administrative areas, borders or municipality labels. The placement layer carries kind
but no owner name, so filters cannot distinguish owners that share a kind.

Hills use stored shade polygons (`green_areas.kind=shade`) with the shaded tone and a summit triangle from
`relief.kind=summit`, with "Name · height m" from the summit's own stored `ele` rounded to whole metres. A summit
without `ele` shows its name alone: `demElevation` is never substituted
([ADR 0049](../../docs/decisions/0049-data-stored-as-shown.md)). Park names use the owner's stored `label_lines` rather
than derived lines. `createMap` adds the summit triangle on demand, since the style has no sprite.

Contour lines stay one faint type every 20 m in `relief.kind=contour`. map-core reads no stored `index` flag: that flag
belongs to data's tile build, where it decides which lines survive low zoom. Their heights are labels along each line,
kept un-flipped: the relief contract runs every contour with higher ground on its left, so the digits face uphill.
MapLibre spaces the labels along each line; the wiki's single column down a hill's sunlit slope is not reproduced.

Settlement names stay with the applications: Web draws its city names today. map-core has no settlement label layer;
drawing them there is Feature #534, outside this task.

Walking paths are drawn by what they are to a walker: stored `pathClass: park` as a cream path over a casing,
`pathClass: trail` and `pathClass: city` as quiet round dots, and stairways with a step pattern. The stored classes also
apply to tracks. A path with no class still uses the trail pattern. The park routes are `park-route-casing` and
`park-routes`: an application that hit-tests walking paths by layer id adds them when it upgrades.

Canonical projection does not supply these former v5 visuals or facts, so core does not invent them:

- Derived shaded and sunlit slope polygons and ridges; only explicitly stored shade polygons remain.
- The `inGreenArea` fallback for legacy `pathClass: main`. A main-class footway or track has no pattern; canonical
  classes are `park`, `city`, and `trail`. Cycleways retain their own pattern.
- Derived green-area name lines: names need a stored `labelLine`.
- Separate coastline strokes and a `display_number` override on building labels; the sea polygon and stored house number
  are used instead.
- Stored label points and lines start at zoom 13, but building-number labels display from zoom 14.81 at 42.7°N; relief
  contours start at zoom 14. Railways project `name` but not `name:en`.

POI symbols and visibility follow the owner's first genuine role, never its geometry `kind` or a stored `category`.
`placeVisibilityLevel(feature, config)` takes `feature.properties.entityId`, `role` (the selected role value), and
optional `visibilityOverride`. The override wins, then the policy's exact `kinds` rule for the role value, its category
default, and finally the fallback. Legacy `id` and `visibilityLevel` are not source inputs. `normalizePlaces` adds a
transient `visibilityLevel` for grouping. `parseVisibilityConfig(rawConfig, policy)` validates and copies policy tables;
policy defaults and fallback cannot use individually reviewed level 1.

The `parking` role has its own blue place category, derived from the role rather than the places contract's `category`
field, and a white P glyph inside the shared round icon and border. The `bus_stop` role has its own blue place category,
derived from `highway=bus_stop` rather than the places contract's `category` field, and a white bus-front glyph inside
the shared round icon and border.

`installPlaces(map, {entities, layers}, config)` accepts catalog entities with optional `iconPoint`
(`[longitude, latitude]`) and projected label placement features in `layers.label_points` and `layers.label_lines`. It
emits one marker per entity that has an `iconPoint` and a POI role (or a shared marker for co-located owners), and
returns `{directory, resolver, layerIds}`. Entities without `iconPoint` or without a POI role are skipped. Duplicate,
dangling or invalid placements and invalid overrides throw. `listingsAtHits(hits, resolver)` resolves both outline hits
with `entityId` and marker hits with `activeIds` as arrays or JSON strings, preserving rendered top-feature order while
deduplicating by owner and retaining `entityPart` from `activeParts` objects or JSON strings. Application code owns
cards and must supply the matching catalog and label placements.

### Canonical identity and placements

`createCanonicalEntityResolver({entities, layers}, config)` is a pure resolver; it does not install POIs. Supply the
catalog's `entities` array (each with optional `iconPoint`), a parsed visibility config, and optionally arrays of
projected GeoJSON features in `layers.label_points` and `layers.label_lines`. `resolve(entityId, entityPart?)` returns
the catalog owner, facts and ID links, ordered `roles`, `visibilityLevel`, and the entity's `iconPoint`, `labelPoint`,
and `labelLine` coordinates (or `null` when absent). Resolve a linked street or building by its ID; no name or spatial
matching is performed. For multipart owners pass the part number to merge its differing facts and links with common
values; omitting it returns only common facts.

Roles are nonempty string values of the owner's own fields, in this precedence: `amenity`, `shop`, `tourism`,
`historic`, `craft`, `office`, `healthcare`, `man_made`, `leisure`, and `highway` (`bus_stop` only). All roles are
returned; the first, even if unknown, alone selects the existing role-value/category visibility policy.
`visibilityOverride` takes priority; legacy `id`, `category` and `visibilityLevel` are not consulted. Missing and
duplicate catalog IDs, duplicate label placements, dangling placements, invalid geometry and invalid visibility
overrides throw. Different owners can share coordinates. The catalog entity's `iconPoint` is the sole source for icon
positions; nothing is read from Point geometries or tile layers for positions. Polygon and line owners need a stored
`iconPoint` in the catalog: no centroid or other position is computed. Inputs and returned values are independent
copies. Full canonical schema validation awaits a released contracts package with the canonical schemas.

### Canonical owner selection

`listingsAtHits(hits, resolver)` resolves a tap to the canonical owner: a road part carrying `bridgeEntityId` lists that
bridge ahead of its `streetEntityId` or own ID; a road without `bridgeEntityId` carrying `streetEntityId` lists that
street; a surface water area carrying `riverEntityId` lists its river owner; an unlinked road or water feature lists
itself. Multiple hits on the same owner deduplicate to one listing.

### Entity highlight

`installEntityHighlight(map)` returns `{show(entityId), clear()}` to draw a selected canonical entity on the basemap.
Layers are added once with a match-nothing filter; `show` and `clear` update their filters to
`['any', ['==', ['get','entityId'], id], ['==', ['get','riverEntityId'], id]]` using the Highlighted colours from
`overlay.js`. The following entity types are highlighted:

- **Surface water areas and green areas** (from `surface` and `green_areas` vector tile source layers): fill + outline
  for polygons. A river shows its own and linked water areas; a park or lake shows its own area.
- **River lines** (from `surface` vector tile source layer, waterway LineStrings): a red casing line drawn below the
  water fill, so it appears only where the river has no water polygon. Width exceeds the base `rivers` line by the
  highlight outline width on both sides.
- **Buildings** (from `buildings` vector tile source layer, `kind=building` polygons): fill + outline.
- **Bridge decks** (from `bridges` vector tile source layer, `kind=bridge` polygons): fill + outline; a selected bridge
  highlights only its stored deck, not linked roads or railways.
- **Streets** (from `roads` vector tile source layer): line across every road part carrying its `streetEntityId`.
- **POI markers** (from the `places` GeoJSON source installed by `installPlaces`): one ring above the matching icon,
  visible at every zoom, including below the icon's visibility threshold. Each marker band records the owners that first
  become active there; the ring matches that derived membership to avoid duplicate rings for later bands.

Basemap layers are in the `entity-highlight` drawing group, placed just below `labels`; marker rings are in
`selected-markers`, above points of interest.

**Install order:** `installPlaces` must be called before `installEntityHighlight` because the POI marker highlight layer
requires the `places` source created by `installPlaces`. Calling `installEntityHighlight` first throws an error naming
the missing source.

### Hit layer IDs

`selectableLayerIds(placeLayerIds)` returns supplied installed POI layer IDs plus style-derived fill and line layer IDs
for buildings, roads, water, green areas and bridge decks. It excludes `surface-land`, `shades`, and all symbol layers,
so applications do not hard-code style layer names. Raised roads are drawn above decks, so where they overlap the road
remains the topmost hit; an exposed deck resolves to its bridge owner.

## Lifecycle

`createMap` installs navigation, scale, frame-scheduled resizing and the local satellite sources. House-number labels
follow the fixed display zoom in the [cartography rules](#cartography). Call `whenMapReady` before installing overlays
or POIs; handle its rejection and the map's `error` events visibly. Dispose with `map.remove()`; the core disconnects
its resize observer. `registerArchiveProtocol` takes the vendored PMTiles module and, optionally, an archive source for
the public app's offline adapter. The caller owns archive/offline policy.

`createGeoJSONOverlay` renders mixed points, lines and polygons and holds an independent selection source. The overlay
starts in the Default state and `setState('editable')` switches it to the Editor's thin green outline; the selection is
always drawn Highlighted, a red outline over a light red fill, from the Penpot primitives card. It accepts GeoJSON
without changing caller-owned features, and `setSelection` also accepts `hitTest` results. Rendered geometry is clipped
to tile boundaries, so pass source features when a large polygon must highlight whole. Source editing, source identity
and cross-file validation belong to the editor and data tooling, not this rendering helper. `installPlaces` uses the
same policy and palette as the public app; public search/selection orchestration stays in the public app.

assets/ holds MapLibre GL JS 6.23.0 as `maplibre-gl.mjs` with its worker, stylesheet and license, plus map-core's
`maplibre-gl-global.mjs` bridge, PMTiles and fonts. The bridge exposes a mutable plain-object copy as
`globalThis.maplibregl`. MapLibre 6 has no UMD script build and requires WebGL2; consumers that need the global load the
bridge as an earlier `<script type="module">`. Apps pinned to an earlier map-core release keep their current loader
until their own upgrade. tools/assemble.mjs is the build-time half of the contract: each application's own build tool
uses it to copy the runtime, assets and verified map data into its artifact. It leaves `*.test.js` out of artifacts, and
`npm pack` leaves them out of the published package while keeping the `src/*`, `tools/*` and `assets/*` paths its
consumers import.

Local `make verify PKG=packages/map-core` is optional for iterating; GitHub's map-core and consumer pipelines gate the
merge. Open the independent [concept app](../../apps/core-demo/README.md) to inspect features visually while iterating.
Builds relocate the package imports and copy one maintained runtime into each independent artifact; the public offline
manifest inventories those modules too. New shared capabilities need a concept control and appropriate tests.

Next extractions can move remaining app-specific selection policy behind an explicit adapter when both consumers need
it. Avoid growing core with editor commands or public-app state.
