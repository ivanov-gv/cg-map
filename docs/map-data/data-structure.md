# Canonical map data structure

This document describes the owner-approved target ownership, checks, and relationships of every canonical map file. It
reflects the canonical structure (2026-12-03) and aligns with the
[Wiki Data - 1.Layers](https://github.com/ivanov-gv/cg-map/wiki/Data---1.Layers) revision `1dc3025`,
[ADR 0049](../decisions/0049-data-stored-as-shown.md), and the
[reviewed data model plan](../plans/reviewed-data-model.md). This is target guidance, not a claim that current sources,
schemas, or pipeline implement the model. The canonical source split remains opt-in: today's reviewed sources and the
version-3 editor bundle produced from them remain the default. The reviewed archive for the released v5 model remains
current; candidate staging does not replace those sources or that archive. Adoption and any archive/release switch
require a separate reviewed migration. This document does not assert a future bundle/schema version or publication.

## Canonical map files (12 GeoJSON + 1 JSON)

The table below summarises each canonical file, what it owns, and its local checks. Detailed check descriptions follow
in the per-file sections.

| File                      | Owns                                                                        | Local checks (summary)                                                                                |
| ------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `administrative.geojson`  | Countries and municipalities                                                | Country non-overlap; municipality in-country containment; municipality non-overlap; gaps allowed      |
| `surface.geojson`         | Physical land and water                                                     | Land/water coverage and non-overlap within declared extent; internal waterbody/area relations         |
| `green-areas.geojson`     | Green areas, protected areas, shades                                        | Shade containment/shared boundaries with owner; shade ownership/cardinality                           |
| `settlements.geojson`     | Settlement points and optional areas                                        | Point-in-own-area when both exist; ownership/cardinality                                              |
| `buildings.geojson`       | Buildings, labels/icon placements, entrances, whole-building business facts | Label containment; entrances on boundary; local ownership and address combinations                    |
| `roads.geojson`           | Roads, streets, junctions/crossings/signals, restrictions                   | Junction agreement; graph topology (connectivity, levels, traversals); bridge owner IDs               |
| `relief.geojson`          | Contours and summits with their own POI facts                               | Contour crossings/orientation; summit/contour relations; elevation relations when values exist        |
| `canyon-rims.geojson`     | Independent rims with optional height/width/attributes                      | Own geometry and value constraints only                                                               |
| `bridges.geojson`         | Independently mapped or explicitly authored decks                           | Own geometry; target for road/railway bridge links                                                    |
| `railways.geojson`        | Tracks, platforms and stations                                              | Own geometry; bridge owner IDs                                                                        |
| `places.geojson`          | Independent POIs with optional reviewed icon points                         | Own geometry/domain checks; same-object facts remain on host object                                   |
| `transport-stops.geojson` | Canonical feed/OSM/local stops                                              | Own positions/identities; optional nonblank names; valid lineage                                      |
| `transit-routes.json`     | Lines, directions, variants, stop occurrences, turnpoints, timing profiles  | Internal IDs; domain/sequence (ownership, offset count = occurrence count, zero start, nondecreasing) |

### Per-file check details

#### `administrative.geojson`

- Geometry: country non-overlap
- Geometry: municipality-in-country containment
- Geometry: municipality non-overlap
- Municipality gaps allowed (e.g., Skadarsko Jezero belongs to no municipality)

#### `surface.geojson`

- Geometry: physical land/water coverage within this file's declared extent
- Geometry: physical land/water non-overlap
- Internal waterbody/area relationships
- A named still-water owner stores one movable `labelPoint` on the Polygon or MultiPolygon part that contains it; river,
  stream and canal owners store their named LineString or MultiLineString parts and own linked area polygons through
  `riverEntityId`
- No administrative geometry dependency

#### `green-areas.geojson`

- Stored, owner-movable `labelLine` placements for named green and protected-area owners
- Geometry: shade containment/shared boundaries with its owner (`greenAreaEntityId`)
- IDs/domain: shade ownership/cardinality
- No blanket green-area non-overlap check
- No water comparison checks

#### `settlements.geojson`

- Geometry: point-in-own-area when both point and area exist
- Ownership/cardinality

#### `buildings.geojson`

- Geometry: label containment
- Geometry: entrances on building boundary
- Local ownership and address combinations

#### `roads.geojson`

- Geometry: junction agreement
- Graph topology: connectivity, levels, permitted/restricted traversals
- Internal graph IDs
- A bridge-tagged linear road part links by `bridgeEntityId` to one `kind: bridge` owner; membership, geometry, and
  unresolved-case reporting are described in [bridge-link assignment](#bridge-link-assignment)
- One street per settlement and folded name; see [street identity](#street-identity).
- No extra restriction/junction geometry copies

#### `relief.geojson`

- Geometry: contour crossings/orientation
- Geometry: summit/contour relations
- Domain: elevation relations when values exist
- No cached comparison results

#### `canyon-rims.geojson`

- Own geometry and value constraints only
- No required river or river-based bank/orientation check

#### `bridges.geojson`

- Own geometry only
- Road and railway `bridgeEntityId` links target its `kind: bridge` owners; relation member ways are preferred, with
  stored outline containment as the fallback
- Partial and ambiguous candidates are reported at staging; tagged parts with no stored deck are counted without error
- No validation-time road/deck coverage check
- No road-buffer geometry cache

#### `railways.geojson`

- Own geometry, declared internal relations, and optional `bridgeEntityId` links from bridge-tagged parts to
  `bridges.geojson`
- Membership-first assignment and partial/ambiguous/no-deck reporting follow
  [bridge-link assignment](#bridge-link-assignment)
- No invented routing or proximity requirement

#### `places.geojson`

- Own geometry/domain checks
- A non-Point area POI may retain its reviewed source Point as `iconPoint`; no position is computed from its area
- Same-object building/summit/waterbody POI facts remain on that object

#### `transport-stops.geojson`

- Own positions/identities
- Optional nonblank names
- Valid lineage
- No reverse lines, raw-ID alias, or side cache

#### `transit-routes.json`

- Internal IDs
- Domain/sequence: valid ownership
- Domain/sequence: offset count equals occurrence count
- Domain/sequence: zero start
- Domain/sequence: nondecreasing offsets
- Stop occurrences may repeat

## Common checks (all files)

Every canonical file validates:

- **Schema, types, ranges**: property names, value types, numeric bounds, required fields.
- **Allowed combinations**: mutually exclusive or co-dependent properties per object kind.
- **Unique identities**: `entityId` uniqueness within the file; `entityVersion` consistency.
- **Source memberships**: provenance linkage to reviewed inputs (OSM, ePodgorica, Copernicus, Natural Earth, local).

## Cross-file checks (only declared ID resolution)

Across canonical map files, the only cross-file checks are:

- **Declared ID resolution**: a reference `entityId` must resolve to an existing object in the target file.
- **Allowed target kind/identity**: the resolved object must be of a permitted kind (e.g., an address
  `addr:streetEntityId` must resolve to a `roads.geojson` feature of kind `street`; an independent POI's
  `buildingEntityId` must resolve to a `buildings.geojson` feature; a street's `settlementEntityId` must resolve to a
  `settlements.geojson` feature of kind `settlement`; an optional rim `riverEntityId` must resolve to a waterbody in
  `surface.geojson`; a road or railway `bridgeEntityId` must resolve to a `bridges.geojson` feature of kind `bridge`; a
  route stop occurrence `stopEntityId` must resolve to a `transport-stops.geojson` feature).

No validation-time cross-file geometry, containment, proximity, name/attribute equality, reverse-membership, or
inferred-classification checks exist. The bridge importer’s geometry use is an assignment step, not a validation-time
cross-file check. If two objects must agree geometrically after publication, they live in the same file (see ADR 0049).

### Bridge-link assignment

The importer leaves `bridgeEntityId` absent unless a road or railway part has a nonempty `bridge` tag other than `no`.
It first matches source way IDs to the member ways of OSM bridge-relation owners. For remaining tagged parts, it
considers every stored deck outline, including relation-owned outlines, and links only when exactly one outline fully
covers the part, allowing the published six-decimal coordinate precision. A relation-member match takes precedence over
geometry matching.

Partial coverage or multiple candidate decks remain unlinked and are listed in the candidate stage's `bridgeLinks`
report with the part ID, candidate deck IDs, and reason; per-deck linked and reported counts are included. Tagged parts
with no intersecting stored deck remain unlinked without an error and contribute only to the no-deck count. After
assignment, cross-file validation checks the target ID and `kind: bridge`, not geometry.

### Street identity

A street is a `kind=street` feature in `roads.geojson`. There is exactly one street per
`(settlementEntityId, normalized name)`. Normalized means case and whitespace folded, with no transliteration.
Settlement scope uses only `place` = city, town, village, or hamlet; neighbourhood and quarter are parts of a settlement
and never scope a street.

- A street outside every settlement has no `settlementEntityId` and is unique per normalized name among such streets.
- Disconnected same-name roads in one settlement belong to one street.
- A road way crossing two settlements is a member of both settlements' streets (shared membership).
- Road links may be incomplete; address-only streets (no road geometry) are valid.
- Addresses bind by `addr:streetEntityId` to the street.
- An address outside every settlement polygon binds through `addr:city` only when it names exactly one settlement;
  otherwise it stays unbound and is reported.
- Settlement polygons are import-time evidence only: never stored as a locality cache, never a cross-file geometry
  check; cross-file validation stays IDs and allowed target kinds.
- Names live only on the street, never copied to roads or addresses.

## Key architectural principles

### Single-fact ownership (one object, one feature, one identity)

Each map fact is stored exactly once. An object has one `entityId` (OSM identity or `local:<uuid>`). No property copies
it.

- **Same object, same card**: A POI that _is_ another object — a hotel that is a building, a summit that is a viewpoint,
  a lake that is an attraction — lives on that object, with its tags and a stored `iconPoint`. Both its outline and its
  icon open the same card.
- **Independent POI**: A POI that only _stands inside_ another object keeps its own feature and a link
  (`buildingEntityId`) to that object.

This rule applies to: building businesses, waterbody POIs, and any other feature that is conceptually the same entity as
its host geometry. Summit POIs are same-object (they live on the summit in `relief.geojson`); they are not independent
POIs with a `buildingEntityId` link.

### Geometry vs ID vs graph/domain checks

- **Geometry checks**: Validate shape validity, non-overlap, containment, shared boundaries, orientation, crossings —
  within the file that owns the geometries.
- **ID checks**: Validate that a declared `entityId` reference resolves to an existing object in the target file, and
  that the target is of an allowed kind.
- **Graph/domain checks**: Validate topology (connectivity, levels, traversals), sequence constraints (offsets, zero
  start, nondecreasing), and domain relations (elevation relations, shade ownership/cardinality) — within the file that
  owns the graph or domain objects.

No check crosses these categories. A geometry check never validates an ID reference; an ID check never validates
geometry; a domain check never validates a cross-file geometry relation.

### Valid municipality gaps

Municipality polygons in `administrative.geojson` **need not cover the entire country**. Gaps are valid and preserved.
Examples: Skadarsko Jezero (Lake Skadar) belongs to no municipality. Do not extend municipality boundaries to fill gaps.
The country polygon may include water; it is not a land mask.

### Administrative vs physical land (no geometry dependency)

There is **no geometry dependency** between `administrative.geojson`, `surface.geojson`, and `green-areas.geojson`:

- `administrative.geojson` owns country/municipality polygons.
- `surface.geojson` owns physical land and water polygons.
- `green-areas.geojson` owns green/protected area polygons and shades.

Physical land is a stored reviewed polygon, not a runtime copy of an administrative polygon or a coastline derivation
(owner decision on [#736](https://github.com/ivanov-gv/cg-map/issues/736)). The candidate acquisition uses the reviewed
v5 land outline, Natural Earth neighbour land and reviewed inland polygons, and subtracts mapped water. This acquisition
input is not a cross-file validation rule. Any future mandatory geometry invariant requires the participating objects to
share a file (per ADR 0049: "Objects that must agree live in the same file").

### Green/water independence

- `green-areas.geojson` has **no water comparison checks**. Green areas and water bodies are independent; overlap or
  adjacency is not validated across files.
- `surface.geojson` owns waterbody names and area/line roles. Green areas do not own waterbody facts.
- Shades in `green-areas.geojson` are stored as polygons linked to their green area (`greenAreaEntityId`). They have
  containment/shared-boundary checks with their owner, and shade ownership/cardinality checks. There is **no blanket
  green-area non-overlap check** — distinct green areas may overlap; only shades are constrained relative to their
  owner.
- A candidate shade ID is `derived:shade-<owner slug>`; a slug collision between different green owners blocks staging.
  Its content version is calculated after geometry rounding with its owner link and slope memberships.

Canonical candidate staging keeps named green and protected-area `labelLine` placements on their source-ID owners, from
the reviewed `data/sources/green-area-label-lines.json` seed. The seed applies the existing long-axis rule to named
owners in a bootstrap canonical stage, clips the result to the owner, and records that stage document's SHA-256; the
importer attaches stored lines by owner ID only. The schema allows `labelLine` on green and protected-area owners. Each
line is a stored, movable value; canonical geometry validation rejects a line outside its owner rather than moving or
regenerating it. Staging also clips reviewed `aspect: shaded` slope polygons to green owners, unions the pieces into at
most one shade per owner, and records each contributing slope ID/version in `sourceMemberships`. These are
candidate-stage inputs and derivations; they do not create runtime labels or cross-file water checks.

### Canyon rims and optional river links

`canyon-rims.geojson` owns independent rims with optional height/width/attributes. A rim may have an optional
`riverEntityId`, but the reference is resolved by ID only. No river-bank or orientation geometry is inferred or checked,
whether or not a river is linked.

### Lineage and provenance

- Every object carries source lineage: OSM identity/version, ePodgorica feed identity, Copernicus DEM derivation
  parameters, Natural Earth, or local `local:<uuid>` with base `sha256:` version.
- Editor changesets record author, reason, and both values in `data/sources/editor-corrections.json` (see
  [PROVENANCE.md](../../data/PROVENANCE.md)).
- Reviewed raw PBF tag corrections are recorded in `data/sources/source-corrections.json` and applied only on exact
  source ID, version, and raw-value matches during candidate import.
- Upstream refresh replays corrections via `make -C data reapply-corrections` (current) or the planned pending-bundle
  workflow (Data #638).
- **Reviewed corrections**: an owner-approved fix of a bad source value (e.g., `way/1390521487` v2 `surface=asfaltww` →
  `asphalt`) is an explicit ledger edit with author, reason, and both values, replayed over each import. No runtime
  override, no widened enum; the raw value stays visible in the ledger history.
- Provenance hashes (`places_facts_sha256`, footprint SHA-256, layer checksums, lifecycle counts) are stored in
  `data/sources/provenance.json` and `data/artifacts/release.json`.
- Source memberships are validated per file; lineage is not used for cross-file geometry inference.

### Placements vs computed caches

- **Placements are stored**: Label points, label lines, icon points, entrance positions — stored values the owner can
  move. Never computed by the build.
- **No cached comparison results**: Contour crossings, summit/contour relations, and summit-height comparisons are
  validation results, not canonical facts. In the target, validation details (including the full mismatch list) belong
  in reports outside canonical sources. The current legacy relief source still has per-summit `heightCheck` values;
  these are not target feature properties.
- **No derived geometry caches**: Terrain-generated ridge/slope geometry, road-buffer bridge geometry, current
  tile-build ocean polygons, and inferred restriction/junction geometry do not belong in target canonical files. Styling
  belongs in map-core style rules.

### Acquisition boundary and legacy implementation

The following tools and derivations describe legacy implementation only; they are not target rules. The target stores
canonical facts with their owning objects and does not create map geometry or classifications by joining independent
files at tile-build time.

- **OSM extraction (legacy):** `data/tools/extract-osm.py` extracts geometry and tags from reviewed PBF. **Target:**
  Acquire upstream source geometry and attributes with their lineage; do not derive canonical facts from other current
  map files.
- **Transit enrichment (legacy):** `data/tools/enrich_stops.py` and `build_transit_routes.py` enrich transit data.
  **Target:** Keep canonical stops and transit records; cross-file relationships are ID references, not copied stop
  facts or geometry checks.
- **Relief build (legacy):** `make -C data build-relief` creates contours, summits, and terrain-derived geometry.
  **Target:** Genuine upstream relief data may be acquired; terrain-generated ridge and slope geometry is not canonical
  target data.
- **Building labels (legacy):** `data/tools/build-building-labels.py` generates labels from OSM PBF. **Target:** Store
  label points, label lines, icon points, and entrance positions as owner-controlled placements; do not generate fresh
  label geometry at tile build.
- **Bridge outlines (legacy):** `data/tools/seed_bridge_outlines.py` seeded outlines once from OSM geometry and roads.
  **Target:** Include only actually mapped/source-provided or authored deck geometry. Road-buffer bridge geometry is not
  allowed, including as a one-time seed.
- **Green-area labels (legacy):** `data/tools/green-area-labels.mjs` derives labels at tile build. **Target:** Store
  owner placements; do not generate label geometry at tile build. Canonical candidate staging seeds the reviewed
  placement file once with this helper and attaches its lines by owner ID.
- **Road classification (legacy):** `data/tools/green-areas.mjs` derives `inGreenArea` at tile build. **Target:** Do not
  derive `inGreenArea` by classifying roads against green areas across independent files.
- **Ocean polygon (legacy):** Tile build derives it from a land outline and OSM coastline. The canonical candidate
  stores reviewed physical land, Natural Earth neighbour land and reviewed inland land, and derives sea as the remaining
  coverage after land and water (owner decision on #736). Land features retain their source identities; no tile-build
  ocean copy is created. See [candidate staging](../runbooks/data.md#canonical-candidate-staging).
- **Ridge and slope geometry (legacy):** The pipeline derives them from terrain. **Target:** Terrain-generated
  ridge/slope geometry is not canonical target data; retain genuine relief source data as acquired from upstream.

### Migration and release boundaries

- **Current status**: The target above is not implemented end to end in current sources, schemas, or pipeline. Existing
  published formats and consumer pins remain unchanged; no exact future bundle/schema version or release is claimed
  here.
- **Released interfaces**: Published schema and package versions are immutable. Consumers adopt a new format only after
  producer and consumer validation and a separately reviewed release.
- **Migration path (planned)**:
  1. Define and validate the exact schemas and fixtures for the target before source adoption.
  2. Migrate current sources to the target in a reviewed change and verify them against those schemas and rules.
  3. Publish a data package only after validation; consumers update their pins in separate reviewed changes.
- **No adapter sidecars, override fields, cached derived facts, or fake empty data** preserve old shape. The canonical
  structure replaces the legacy structure directly.
- **Legacy geometry identity**: OSM IDs are preserved where available; `local:<uuid>` for editor-created objects. Legacy
  geometry without reliable upstream identity is documented in provenance, not forced into a false identity.
- **Adoption state**: The candidate is reproducible from committed inputs, and a reviewed archive can be built only
  through an explicit command. Today's reviewed sources and the version-3 editor bundle produced from them remain the
  default, while the reviewed archive for the released v5 model remains current. Adopting the canonical split and
  switching the archive require a separate reviewed migration and consumer update (owner decision on #682). See
  [data runbook](../runbooks/data.md) for commands.

## Legacy file mapping in the target

This mapping describes the target ownership of legacy file responsibilities; it does not mean the migration is complete.

| Legacy file                                              | Target owner                                      | Notes                                                                                          |
| -------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `border-edges.geojson`                                   | `administrative.geojson`                          | Shared municipality edges stored as polygon boundaries; topology check keeps them equal.       |
| `context-countries.geojson`                              | `administrative.geojson`                          | Country polygon owned there; context copy removed.                                             |
| `building-labels.geojson` / `building-entrances.geojson` | `buildings.geojson`                               | Labels, icon placements, entrances stored on building features.                                |
| `settlement-areas.geojson`                               | `settlements.geojson`                             | Optional settlement areas stored with their point.                                             |
| `road-nodes.geojson` / restriction files                 | `roads.geojson`                                   | Junctions, crossings, signals, restrictions stored with roads; graph topology checks internal. |
| `contours.geojson` / `summits.geojson`                   | `relief.geojson`                                  | Contours and summits in one file; elevation relations checked internally.                      |
| `ridges.geojson` / `slopes.geojson`                      | `green-areas.geojson` (shades) / retired          | Shades stored as polygons linked to green areas. Ridge/slope derivation retired (ADR 0049).    |
| `transit-network.json`                                   | `transport-stops.geojson` + `transit-routes.json` | Canonical stops and ID-only route references. Stop side not required.                          |

## Caches and build artifacts (outside canonical sources)

- `.build/relief-report.json` — full mismatch list and build inputs for relief.
- `.build/tiles/layer-metadata.json`, `.build/tiles/layer-stats.json` — tile builder metadata.
- `data/artifacts/*.pmtiles` — PMTiles archives (content-addressed, selected by `release.json`).
- `data/artifacts/release.json` — checksummed release metadata.
- `data/sources/provenance.json` — reviewed counts, SHA-256, snapshot timestamp, coverage, relief/bridge parameters.
- `data/sources/editor-corrections.json` — changeset history with author, reason, both values.

These are **not** canonical map files. They are build outputs, provenance records, or release metadata. They are
regenerated from canonical sources and reviewed provenance; they are not edited directly.

## Links

- [Data licensing](data-license.md) — attribution and redistribution terms.
- [Building numbers](building-numbers.md) — label source recovery, placement, refresh.
- [Data runbook](../runbooks/data.md) — operational procedures for extraction, validation, rebuild, release.
- [System architecture](../system-architecture/architecture.md) — implemented system boundaries, data modes, contracts.
- [Ownership](../system-architecture/ownership.md) — team boundaries, Map data team scope.
- [ADR 0049: Data is stored as it is shown](../decisions/0049-data-stored-as-shown.md) — core principle.
- [Reviewed data model plan](../plans/reviewed-data-model.md) — history of this alignment work.
- [Wiki Data - 1.Layers](https://github.com/ivanov-gv/cg-map/wiki/Data---1.Layers) — owner source of truth (read-only).
