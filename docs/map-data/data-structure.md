# Canonical map data structure

This document describes the authoritative ownership, checks, and relationships of every canonical map file. It reflects
the owner-approved canonical structure (2026-12-03) and aligns with the
[Wiki Data - 1.Layers](https://github.com/ivanov-gv/cg-map/wiki/Data---1.Layers) revision `1dc3025`,
[ADR 0049](../decisions/0049-data-stored-as-shown.md), and the
[reviewed data model plan](../plans/reviewed-data-model.md). Current code and data may not yet implement the full target
model; this document records the canonical target.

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
| `roads.geojson`           | Roads, streets, junctions/crossings/signals, restrictions                   | Junction agreement; graph topology (connectivity, levels, traversals); internal graph IDs             |
| `relief.geojson`          | Contours and summits with their own POI facts                               | Contour crossings/orientation; summit/contour relations; elevation relations when values exist        |
| `canyon-rims.geojson`     | Independent rims with optional height/width/attributes                      | Own geometry and value constraints only                                                               |
| `bridges.geojson`         | Independently mapped or explicitly authored decks                           | Own geometry only                                                                                     |
| `railways.geojson`        | Tracks, platforms and stations                                              | Own geometry and declared internal relations                                                          |
| `places.geojson`          | Independent POIs with authoritative geometry                                | Own geometry/domain checks; same-object facts remain on host object                                   |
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
- No administrative geometry dependency

#### `green-areas.geojson`

- Geometry: shade containment/shared boundaries with its owner (`shadeOwnerEntityId`)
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
- No required road/deck coverage check
- No road-buffer geometry cache

#### `railways.geojson`

- Own geometry and declared internal relations
- No invented routing or proximity requirement

#### `places.geojson`

- Own geometry/domain checks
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
  `buildingEntityId` must resolve to a `buildings.geojson` feature; an optional rim `riverEntityId` must resolve to a
  waterbody in `surface.geojson`; a route stop occurrence `stopEntityId` must resolve to a `transport-stops.geojson`
  feature).

No cross-file geometry, containment, proximity, name/attribute equality, reverse-membership, or inferred-classification
checks exist. If two objects must agree geometrically, they live in the same file (see ADR 0049).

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

Country extent is not a land mask; it may include water. Neither representation is derived from the other. Any future
mandatory geometry invariant requires the participating objects to share a file (per ADR 0049: "Objects that must agree
live in the same file").

### Green/water independence

- `green-areas.geojson` has **no water comparison checks**. Green areas and water bodies are independent; overlap or
  adjacency is not validated across files.
- `surface.geojson` owns waterbody names and area/line roles. Green areas do not own waterbody facts.
- Shades in `green-areas.geojson` are stored as polygons linked to their green area (`shadeOwnerEntityId`). They have
  containment/shared-boundary checks with their owner, and shade ownership/cardinality checks. There is **no blanket
  green-area non-overlap check** — distinct green areas may overlap; only shades are constrained relative to their
  owner.

### Canyon without river

`canyon-rims.geojson` owns independent rims with optional height/width/attributes. **No required river or river-based
bank/orientation check exists**. A rim without a river is valid and not compared with a centreline. The "river on the
right" orientation rule applies only when a river is explicitly linked.

### Lineage and provenance

- Every object carries source lineage: OSM identity/version, ePodgorica feed identity, Copernicus DEM derivation
  parameters, Natural Earth, or local `local:<uuid>` with base `sha256:` version.
- Editor changesets record author, reason, and both values in `data/sources/editor-corrections.json` (see
  [PROVENANCE.md](../../data/PROVENANCE.md)).
- Upstream refresh replays corrections via `make -C data reapply-corrections` (current) or the pending-bundle workflow
  (pending-v6, Data #638).
- Provenance hashes (`places_facts_sha256`, footprint SHA-256, layer checksums, lifecycle counts) are stored in
  `data/sources/provenance.json` and `data/artifacts/release.json`.
- Source memberships are validated per file; lineage is not used for cross-file geometry inference.

### Placements vs computed caches

- **Placements are stored**: Label points, label lines, icon points, entrance positions — stored values the owner can
  move. Never computed by the build.
- **No cached comparison results**: Contour crossing checks, summit/contour relations, height mismatches — validated at
  release, not stored as cached booleans. The per-summit `heightCheck` (`missing`/`mismatch`/`ok`) is a domain fact
  stored on the feature; the full mismatch list lives in the build report (`.build/relief-report.json`), not in the
  canonical sources.
- **No derived geometry caches**: Ridge/slope derivation, road-buffer geometry, derived ocean polygon, inferred
  restriction/junction geometry — retired. If it must be shown, it is stored; if it is styling, it is in map-core style
  rules.

### Acquisition from upstream vs derivatives of current map

| Source                   | Acquired from upstream                                                       | Derived from current map                                                   |
| ------------------------ | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| OSM (geometry, tags)     | `data/tools/extract-osm.py` with reviewed PBF                                | —                                                                          |
| ePodgorica (transit)     | `data/tools/enrich_stops.py`, `build_transit_routes.py`                      | —                                                                          |
| Copernicus DEM           | `make -C data build-relief` (contours, summits, slopes, ridges, canyon rims) | —                                                                          |
| Natural Earth            | Context country outlines (preserved input)                                   | —                                                                          |
| Local editor changes     | `make -C data apply-changeset`                                               | —                                                                          |
| Building labels          | `data/tools/build-building-labels.py` (from OSM PBF)                         | —                                                                          |
| Place visibility levels  | `data/tools/apply-place-visibility.mjs` (policy applied to places)           | —                                                                          |
| Bridge outlines (traced) | `data/tools/seed_bridge_outlines.py` (seeded once from OSM + roads)          | —                                                                          |
| Green area labels        | —                                                                            | Derived at tile build (`data/tools/green-area-labels.mjs`)                 |
| Roads `inGreenArea`      | —                                                                            | Derived at tile build (`data/tools/green-areas.mjs`)                       |
| Derived ocean polygon    | —                                                                            | Computed at tile build from land outline + OSM coastline                   |
| Ridge/slope (retired)    | —                                                                            | Was derived; now shades in `green-areas.geojson`, ridges/rims in own files |

**Rule**: Derived values that must be shown or validated are seeded once into canonical files (bridge outlines, shades,
rims). Transient tile-build derivations (green area labels, `inGreenArea`, ocean polygon) are not in canonical sources
and are recomputed at every build.

### Migration and release boundaries

- **Released schemas/pins are immutable**: Published `@ivanov-gv/map-data`, `@ivanov-gv/map-contracts`,
  `@ivanov-gv/map-core` versions never change. Consumers pin exact versions.
- **Unreleased bundle (bundle6) is editable**: The canonical 13-file structure (`editor-bundle.schema.json` version 2)
  is the target for the pending-v6 work (Data #638, Contracts #637). Current released data uses the legacy 8/14-file
  structure.
- **Migration path**:
  1. Pending-v6 tools validate, apply, and replay corrections on a separate pending bundle (`data/tools/pending/`); they
     do not change `data/sources`.
  2. Owner reviews the pending bundle against the canonical structure above.
  3. On approval, the pending bundle replaces `data/sources` in a single reviewed change, `make -C data build-data`
     regenerates the archive, and a new `@ivanov-gv/map-data` release is published.
  4. Consumers bump their pins in separate reviewed changes.
- **No adapter sidecars, override fields, cached derived facts, or fake empty data** preserve old shape. The canonical
  structure replaces the legacy structure directly.
- **Legacy geometry identity**: OSM IDs are preserved where available; `local:<uuid>` for editor-created objects. Legacy
  geometry without reliable upstream identity is documented in provenance, not forced into a false identity.

## Retired files (folded into canonical owners)

| Retired file                                             | Folded into                                       | Notes                                                                                          |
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
