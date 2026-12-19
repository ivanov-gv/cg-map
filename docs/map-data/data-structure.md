# Canonical map data structure

This document describes the owner-approved ownership, checks, and relationships of every canonical map file. It reflects
the canonical structure (2026-12-06) and aligns with the
[Wiki Data - 1.Layers](https://github.com/ivanov-gv/cg-map/wiki/Data---1.Layers) revision `1dc3025`,
[ADR 0049](../decisions/0049-data-stored-as-shown.md), and the
[reviewed data model plan](../plans/reviewed-data-model.md). The canonical documents are the reviewed sources and the
default archive input.

## Canonical map files (12 total: 11 GeoJSON + 1 JSON)

The table below summarises each canonical file, what it owns, and its local checks. Detailed check descriptions follow
in the per-file sections.

| File                     | Owns                                                                        | Local checks (summary)                                                                                |
| ------------------------ | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `administrative.geojson` | Countries and municipalities                                                | Country non-overlap; municipality in-country containment; municipality non-overlap; gaps allowed      |
| `surface.geojson`        | Physical land and water                                                     | Land/water coverage and non-overlap within declared extent; internal waterbody/area relations         |
| `green-areas.geojson`    | Green areas, protected areas, shades                                        | Shade containment/shared boundaries with owner; shade ownership/cardinality                           |
| `settlements.geojson`    | Settlement points and optional areas                                        | Point-in-own-area when both exist; ownership/cardinality                                              |
| `buildings.geojson`      | Buildings, labels/icon placements, entrances, whole-building business facts | Label containment; entrances on boundary; local ownership and address combinations                    |
| `roads.geojson`          | Roads, streets, junctions/crossings/signals, restrictions                   | Junction agreement; graph topology (connectivity, levels, traversals); bridge owner IDs               |
| `relief.geojson`         | Contours and summits with their own POI facts                               | Contour crossings/orientation; summit/contour relations; elevation relations when values exist        |
| `canyon-rims.geojson`    | Independent rims with optional height/width/attributes                      | Own geometry and value constraints only                                                               |
| `bridges.geojson`        | Independently mapped or explicitly authored decks                           | Own geometry; referenced by road/railway bridge IDs                                                   |
| `railways.geojson`       | Tracks, platforms and stations                                              | Own geometry; bridge owner IDs                                                                        |
| `places.geojson`         | Independent POIs, including bus-stop places (`highway=bus_stop`)            | Own geometry/domain checks; same-object facts remain on host object                                   |
| `transit-routes.json`    | Lines, directions, variants, stop occurrences, turnpoints, timing profiles  | Internal IDs; domain/sequence (ownership, offset count = occurrence count, zero start, nondecreasing) |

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
- Road and railway `bridgeEntityId` values resolve to `kind: bridge` owners in `bridges.geojson`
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
- Road and railway `bridgeEntityId` links resolve to its `kind: bridge` features
- Missing links are not inferred from proximity or geometry

#### `railways.geojson`

- Own geometry, declared internal relations, and optional `bridgeEntityId` links from bridge-tagged parts to
  `bridges.geojson`
- No invented routing or proximity requirement

#### `places.geojson`

- Own geometry/domain checks
- A non-Point area POI may retain its reviewed source Point in an `iconPoint` `[longitude, latitude]` array; if absent,
  its icon point is chosen once at import inside the area and stored; it is never recomputed and is edited in Editor
- `ref:epodgorica` values are unique and appear only on `amenity=parking` places
- Same-object building/summit/waterbody POI facts remain on that object

#### `transit-routes.json`

- In Podgorica, public-transport lines and bus stops come only from ePodgorica; OSM lines and stops are used only where
  ePodgorica has no network
- Internal IDs
- Domain/sequence: valid ownership
- Domain/sequence: offset count equals occurrence count
- Domain/sequence: zero start
- Domain/sequence: nondecreasing offsets
- Stop occurrences may repeat
- Stored line colours are lowercase `#rrggbb` values with at least 4.5:1 contrast against white.
- Lines whose variants share a stop have different colours; no source publishes line colours, so cg-map assigns them
  once and maintains them as reviewed source data.
- Podgorica variants may store a street `path` as longitude/latitude positions. No source publishes these line shapes,
  so each path is routed once at import over the OSM car network, simplified with Douglas–Peucker at a 1 m tolerance,
  and stored to six decimal places; paths are edited in Editor and builds never recompute them.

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
  route `stopIds` entry must resolve to a `places.geojson` feature with `highway=bus_stop`).

No validation-time cross-file geometry, containment, proximity, name/attribute equality, reverse-membership, or
inferred-classification checks exist. Bridge links, like other cross-file relationships, are checked by ID and target
kind only. If two objects must agree geometrically after publication, they live in the same file (see ADR 0049).

### Street identity

A street is a `kind=street` feature in `roads.geojson`. There is exactly one street per
`(settlementEntityId, normalized name)`. Normalized means case and whitespace folded, with no transliteration.
Settlement scope uses only `place` = city, town, village, or hamlet; neighbourhood and quarter are parts of a settlement
and never scope a street.

- A street outside every settlement has no `settlementEntityId` and is unique per normalized name among such streets.
- Street identity and `settlementEntityId` are validated in `roads.geojson`; duplicate folded names are refused.
- An address's `addr:streetEntityId` is an ID reference to a street in `roads.geojson`.
- Names live on the street; validation does not infer a street or copy its name to an address.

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

### Reshape, never fill or hide

- Reshape existing data and keep the current look. Do not invent, download or silently drop facts to fill a gap; report
  the gap and leave it for the owner to edit.
- A new optional, editable property gets its rules, checks and tiles but no values on existing objects, not even ones
  converted from the old style. If appearance depends on an unset value, use a style default, never a rule by object
  name, and ask how it should render.
- Never hide a wrong value with a view-only field, override, rule by name, tolerance, or a check that copies agree. Fix
  the source, or leave the problem visible and report it. Compute a value from its source (an area from the border), not
  from a second stored number.
- Before v1, report size and performance numbers as information only. Act on correctness and structure: wrong or
  duplicated facts, missing reviewed inputs, silent failures.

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

Physical land is a stored reviewed polygon, not a runtime copy of an administrative polygon or a coastline derivation.
The archive build consumes the stored land and water in `surface.geojson`; it does not acquire or subtract geometry from
other map documents. Any mandatory geometry invariant requires the participating objects to share a file (per ADR 0049:
"Objects that must agree live in the same file").

### Green/water independence

- `green-areas.geojson` has **no water comparison checks**. Green areas and water bodies are independent; overlap or
  adjacency is not validated across files.
- `surface.geojson` owns waterbody names and area/line roles. Green areas do not own waterbody facts.
- Shade features are locally owned polygons in `green-areas.geojson`, linked to their owner by `greenAreaEntityId`. They
  have containment/shared-boundary and ownership/cardinality checks; shade geometry is stored rather than generated
  during the archive build. There is **no blanket green-area non-overlap check** — distinct green areas may overlap.
- Named green and protected-area owners may store a movable `labelLine`; geometry validation rejects a line outside its
  owner rather than moving or regenerating it.

### Canyon rims and optional river links

`canyon-rims.geojson` owns independent rims with optional height/width/attributes. A rim may have an optional
`riverEntityId`, but the reference is resolved by ID only. No river-bank or orientation geometry is inferred or checked,
whether or not a river is linked.

### Lineage and provenance

- Every object carries source lineage: OSM identity/version, ePodgorica feed identity, Copernicus DEM derivation
  parameters, Natural Earth, or local `local:<uuid>` with base `sha256:` version.
- `data/sources/provenance.json` records source snapshots, acquisition/licensing facts, and source attributions; the
  release records hashes for the 13 canonical documents.
- `data/sources/source-corrections.json` and `data/sources/green-resolutions.json` retain reviewed decisions for the
  future #816 importer. Raw-tag corrections apply only on exact source ID, version, and raw-value matches.
- Feed provenance sidecars retain source and licence details; these ledgers and sidecars do not replace canonical facts.
- Source memberships are validated per file; lineage is not used for cross-file geometry inference.

### Stored placements and validation results

- Label points, label lines, icon points, and entrance positions are stored values on their owning features; the build
  validates but does not reposition them.
- Geometry and identity checks do not add comparison results or derived geometry to the canonical documents.

## Current sources and build

The 12 GeoJSON owner documents and `transit-routes.json` in `data/sources/` are the canonical map facts. Run
`make -C data build-data` to validate these documents against Data's pinned contracts and build the PMTiles archive,
`release.json`, and `map-catalog.json`. The build consumes canonical sources; it is not a PBF import.

`source-corrections.json` and `green-resolutions.json` remain reviewed inputs for #816, alongside the retained feed
provenance sidecars. The planned importer will refresh from the pinned PBF using the current canonical documents as its
starting state; corrections remain exact-ID/version/raw-value matches. None of these records is an alternate map owner.

## Generated build outputs

- `data/artifacts/*.pmtiles`, `release.json`, and `map-catalog.json` are generated by `build-data` and must not be
  edited by hand.
- `.build/archive-comparison.json` and `.build/archive-comparison.md` compare a fresh archive with the committed
  release; they are not release artifacts.
- `.build/tiles/` contains intermediate tile-build outputs, not canonical map data.
- `data/sources/provenance.json` records reviewed source lineage and attribution; the release records hashes of the 13
  canonical documents.

## Links

- [Data licensing](data-license.md) — attribution and redistribution terms.
- [Building numbers](building-numbers.md) — canonical building, address, and entrance facts.
- [Data runbook](../runbooks/data.md) — operational procedures for validation, rebuild, and release.
- [System architecture](../system-architecture/architecture.md) — implemented system boundaries, data modes, contracts.
- [Ownership](../system-architecture/ownership.md) — team boundaries, Map data team scope.
- [ADR 0049: Data is stored as it is shown](../decisions/0049-data-stored-as-shown.md) — core principle.
- [Reviewed data model plan](../plans/reviewed-data-model.md) — history of this alignment work.
- [Wiki Data - 1.Layers](https://github.com/ivanov-gv/cg-map/wiki/Data---1.Layers) — owner source of truth (read-only).
