# Map data

Ownership: map-data team. This npm workspace owns acquisition, source snapshots, provenance/quality, imagery, tile
generation, and reviewed releases.

| Directory          | Purpose                                                                             |
| ------------------ | ----------------------------------------------------------------------------------- |
| sources/           | Editable geometry, derived relief vectors, places, levels, provenance, and metadata |
| imagery/podgorica/ | Bundled satellite sample with its own provenance                                    |
| artifacts/         | Reviewed content-addressed archive and release.json                                 |
| tools/             | Extraction, validation, tiling, packaging, release metadata                         |
| tests/             | Data contract tests and a small Podgorica fixture                                   |

From repository root: `make -C data check`. Local `make verify PKG=data` and full rebuilds need the pinned Python
requirements in `tools/requirements.txt`; install them in a virtualenv as described in the
[data runbook](../docs/runbooks/data.md#geometry-edits-or-refreshes). CI installs the same requirements before data
verification; tests are not skipped when `osmium` is missing.

Full rebuild: `make -C data build-data`. The five relief sources are rebuilt separately with
`make -C data build-relief PYTHON=~/.cache/cg-map/venv/bin/python` after installing the pinned GIS packages in that
venv; their raster inputs and derivation report stay outside Git, and their vectors, counts and hashes are reviewed
here.

From this workspace: `npm run check`, `npm run build`, `npm test`. The full build is deliberately expensive.
Viewing/building the web uses the committed reviewed archive instead. The reviewed data is also published as
[`@ivanov-gv/map-data`](../docs/runbooks/release.md#releasing-map-data) for app tests.

## Published vector layers

`data/tools/tile-layers.mjs` defines the layers for both the current legacy archive and the opt-in canonical v6 tile
build. Each mode selects and filters source fields with its own table and emits matching layer metadata; the default
build and pack path remain on the legacy table.

The current legacy archive's layers, source files, zooms and fields are listed in the
[archive layers table](../docs/runbooks/data.md#archive-layers).

The legacy archive keeps low zooms light: paths and footways are withheld below zoom 14, minor summits and unnamed
settlements appear only at their detail zooms, and road nodes and entrances are detail-only. Turn restrictions are
topological relations, and transit routes are ordered stop lists with directions; neither is display geometry, so both
remain JSON sources rather than tile layers. Full building tags stay in `buildings.geojson` for the editor; the current
archive carries only `kind` and `building:levels`.

Source provenance is described in [PROVENANCE.md](PROVENANCE.md). The data validator uses
[shared contracts](../packages/contracts/README.md), never web implementation.

`check-data` also validates the [source entity contract](../packages/contracts/README.md#source-entity-identity) in the
adopted source GeoJSON files. The extractor writes one feature per line, sorted by entity ID, part and canonical bytes;
extracted OSM coordinates use six decimals. Preserved snapshots keep their published precision and source-specific IDs.
Importer-added features receive a `local:<uuid>` identity and a content version. See the contract for the ID namespaces
and the meaning of a content version.

## Explicit canonical-v6 assembly (current sources and version-3 bundle remain default)

The canonical v6 source split is opt-in. Today's reviewed source files remain in `data/sources`, and the default
producer continues to emit editor bundle version 3. The reviewed archive for the released v5 model remains current.
Candidate staging and assembly do not adopt these sources or replace that archive; source adoption and any
archive/release switch require a separate reviewed migration.

`tools/canonical-tile-layers.mjs` and `tools/canonical-app-data.mjs` expose the Data-owned projections for the final
12-GeoJSON + 1-JSON model. They accept a caller-supplied `Map` keyed by those canonical filenames; they do not read
`data/sources` or choose a legacy fallback. `readCanonicalBundle` validates the complete v6 source set against its
shared schemas and registry before either assembly path uses it.

`projectCanonicalTileLayers(documents)` returns one `FeatureCollection` per owner layer, plus `label_points`,
`label_lines` made only from saved `labelPoint` and `labelLine` values. It keeps owner geometry intact, preserves a
stored `entityPart` on split tile features, and uses `entityId` as a property rather than a generated feature index.
Label overlays retain selected building-owner text, including an `addr:housenumber` only when the building owns it, and
authored `visibilityOverride`. POI marker positions come from the catalog's owner `iconPoint`, not a tile layer. Road
names are joined only through `streetEntityId`; null graph records remain outside display layers. Railway features
retain their source `bridge`, `tunnel`, and `layer` tags through canonical projection; no railway level is derived.
Bridge-tagged road and railway parts link to stored deck owners through `bridgeEntityId`; relation membership takes
priority over contained geometry matching, including for non-member parts on relation-owned outlines. Partial or
ambiguous matches are reported during staging, while unmatched parts with no stored deck remain unlinked. See the
[canonical data structure](../docs/map-data/data-structure.md) for the link and validation rules.

Canonical address normalization keeps each address fact on its exact source owner: a building's direct raw number stays
on its Polygon, existing place and entrance owners keep their source-node facts, and an unowned address node is a
`kind:address` Point in `buildings.geojson` at its pinned PBF coordinates. Label-derived number aggregates are retired;
the separately stored building `labelPoint` remains a placement annotation and is never substituted for a source Point.
Canonical road nodes keep their source identity and selected-way memberships. Selected-road membership can own a node's
level or non-building passage entrance; required graph endpoints and restriction nodes remain in the road source
lineage. A non-member point needs explicit road-control evidence (`highway` road-node kind, `crossing`, or
`traffic_signals`): generic `floor`, `level`, `layer`, `ref`, or `entrance` tags alone do not establish road ownership.
Role-classified POIs may omit a primary `name`; supported localized names remain on that place owner and are never
copied into a fabricated primary name. An optional address-to-building link comes only from a reviewed keyed label
association, is noted as an annotation, and must resolve within `buildings.geojson` to building Polygon parts whose
union covers the Point. Raw `addr:street` text is not projected or joined: a caller may supply a reviewed ID binding to
`addr:streetEntityId`; candidate staging reads the raw name transiently and applies exact settlement-scoped matching to
remaining address owners without copying it onto the canonical owner. It uses the highest-ranked containing settlement
polygon and resolves equal-rank overlaps only when folded `addr:city` matches exactly one settlement name. Outside all
polygons, only one exact folded `addr:city` match among eligible settlements can establish scope; there is no default
city, fuzzy match, or accent stripping. A matching road street is reused, otherwise one geometryless address-only street
is created for the settlement and folded street name, using the most frequent exact address spelling; a spelling tie is
a blocker. Existing reviewed bindings take priority and a different scoped match is reported without replacing them. The
address report counts reviewed-link and scope bindings, created address-only streets, and unresolved bindings by reason.
This candidate address kind is defined by the shared contract from #681, but the reviewed snapshot has not adopted it;
the canonical compilers remain opt-in and do not migrate or replace the published archive.

### Producing a canonical candidate

`tools/stage-canonical-candidate.py` builds a separate candidate without adopting sources or replacing the reviewed
archive; see the [canonical candidate staging procedure](../docs/runbooks/data.md#canonical-candidate-staging) for its
inputs, behavior and report semantics.

The surface stage uses the reviewed physical land polygon, Natural Earth neighbours and the reviewed inland land
polygons, retaining each source's identity and lineage. Mapped water is subtracted and sea is the remaining coverage.
The stage checks the reviewed land's representative point, sea-land separation and exactly one connected sea component;
these are acquisition checks, not cross-file canonical validation. Area boundaries use a shared precision grid where
needed; the acquisition report lists the surface features on that grid.

The required `sources/source-corrections.json` ledger applies reviewed raw-tag values only when source ID, version, and
raw value match exactly; stale entries block staging, and reports retain both values.

When roads are built from the pinned PBF, named ways are grouped by normalized `name` within each intersected settlement
polygon of the highest place rank (`city` > `town` > `village` > `hamlet`); disconnected ways with the same name share a
street. Thus a hamlet inside a village does not create a second street scope for a way within both polygons. Named ways
outside all eligible polygons are reported as unscoped streets, grouped by name without a nearest-settlement guess. A
way crossing settlements of the same highest rank belongs to each scoped street it intersects, while its road feature
links to the street with the longer intersection; an exact tie between equal-rank scopes blocks the candidate. The
report counts ways whose lower-ranked scopes were discarded. Settlement geometry is transient import evidence: only the
street's `settlementEntityId` is written, and no cross-file geometry validation is added.

Shared POI-role scalars (`amenity`, `shop`, `tourism`, `historic`, `craft`, `office`, `healthcare`, `man_made`, and
`leisure`) remain on owner tiles and catalog facts. When a reviewed v5 place Point becomes a non-Point owner during
normalization, its position is retained as the owner's `iconPoint`, rounded to six decimals. No position is computed
from area geometry. The catalog copies an owner's stored `iconPoint`; when that field is absent, a POI-role Point in
`places.geojson` supplies its own coordinates. An explicit stored `iconPoint` takes precedence over a Point geometry.
These are copied source positions, not centroids or other inferred placements; unplaced non-Point owners have no
`iconPoint`.

Named lakes, ponds, reservoirs, basins, and generic water owners retain their reviewed stored `labelPoint` in
`label_points`; a tile build never chooses a replacement point. River, stream, and canal line parts use one logical
owner ID, and a crossing river-area polygon carries that owner's `riverEntityId` in both the `surface` tile layer and
the map catalog.

`compileCanonicalAppData(documents)` returns `{entities, transitRoutes}`. `entities` is sorted by `entityId` and
contains one `{entityId, owner, kind?, facts, links, iconPoint?, parts?}` record per owner ID. Shared facts and links
are present once at the entity root. The optional root `iconPoint` is copied from a stored owner position, or from the
coordinates of a POI-role `places.geojson` Point when no stored position exists. An explicit stored position wins; no
position is derived from area geometry. When one source entity has any numbered geometry part, `parts` is an object
keyed by each decimal `entityPart` value; each value is `{facts, links}` containing only the fields that vary or are
present on that part rather than on every part. A lone numbered source part still produces its `parts` key, so a tile's
`entityPart` always resolves. For example, split road endpoints and rim heights remain in their corresponding part.
Repeated IDs must use distinct nonnegative safe-integer `entityPart` values; missing or invalid keys, different owner
documents or kinds, and conflicting geometry, facts, links or `iconPoint` for the same part are rejected. An identical
repeat of a part is deduplicated. Conflicting stored positions are rejected; without a stored position, different Point
coordinates for one owner are rejected. A stored position overrides Point geometry, and the one owner-level position is
never copied into individual parts. The serialized catalog contains no geometry, lineage or `entityPart` inside the part
records. Settlement owners retain optional `wikidata` and `capital` strings and integer `admin_level`, including
polygon-only settlements; absent source values remain absent. A linked `settlement-area` retains its identity and
settlement link without copied settlement facts.

For example, one split road is represented as one owner record with its common class and street link at the root and its
different endpoint links by part:

```json
{
  "entityId": "way/6001",
  "owner": "roads.geojson",
  "kind": "residential",
  "facts": {"pathClass": "city"},
  "links": {"streetEntityId": "way/6003"},
  "parts": {
    "0": {"facts": {}, "links": {"startNode": "node/6100", "endNode": "node/6101"}},
    "1": {"facts": {}, "links": {"startNode": "node/6101", "endNode": "node/6102"}}
  }
}
```

`transitRoutes` keeps `version` and these normalized fields only: lines (`entityId`, optional `entityPart`, `number`,
`name`, `network`, `colour`), directions (`entityId`, optional `entityPart`, `lineEntityId`, `headsign`), variants
(`entityId`, optional `entityPart`, `directionEntityId`, `stops`), and timing profiles (`entityId`, optional
`entityPart`, `variantEntityId`, `offsets`). Required direction headsigns are copied exactly, including empty strings;
unrelated optional empty strings remain omitted. It omits lineage, timing provenance and retired endpoint municipality
caches. POI roles remain as source fields on their owner: no `poiKind`, `natural=peak` summit alias, category,
area-derived icon point, default visibility level, or reverse stop-to-route list is added. Both compilers expect the
caller to validate the canonical source schemas before passing the complete document map. The catalog retains an
authored `visibilityOverride` on relevant POI owners; it does not calculate a default from category or visibility rules.

`writeCanonicalBundle` writes the exact 13-file v6 set plus a manifest containing source-byte SHA-256, byte size, and
the shared `featureCount` (GeoJSON feature count, or the sum of normalized top-level transit record collections). It
preserves each validated source file byte-for-byte. To assemble a staged bundle from an already prepared directory, run
from `data/`:

```sh
node tools/editor-bundle.mjs --canonical-source <13-file-directory> --output-directory .build/canonical-bundle \
  --contracts-directory ../packages/contracts
node tools/build-tiles.mjs --canonical-bundle .build/canonical-bundle --output-directory .build/canonical-tiles \
  --contracts-directory ../packages/contracts
```

The second command uses only canonical owner projections and stored placements, writes no positional feature IDs or
legacy-derived geometry, and keeps its output separate from `.build/tiles`. `copyMapData` also accepts the explicit
`mode: 'canonical-v6'` with `canonicalSourceDirectory` and `contractsDirectory`; it verifies the existing reviewed
archive, then writes `map-catalog.json` with the exact `{version: 1, entities, transitRoutes}` envelope and local
satellite assets. Before replacing app-data output, it validates the compiled catalog against the caller's
`map-catalog/v1` schema; a missing or incompatible schema fails while preserving the previous output. This mode does not
emit legacy `places.geojson`, `building-labels.geojson`, or `place-visibility.json` copies. A separate
[explicit preview option](../docs/runbooks/data.md#build-an-isolated-canonical-archive-candidate) binds a built
canonical archive to its bundle and includes visibility inputs. The canonical commands do not change the default
application build, package behavior, or reviewed archive. Source adoption and any archive/release switch are separate
work; staging alone does not finalize them.

### Building an isolated canonical archive candidate

Build and compare a candidate archive without adopting it using the
[isolated canonical archive procedure](../docs/runbooks/data.md#build-an-isolated-canonical-archive-candidate). The
reviewed archive and `make -C data build-data` remain on the legacy path.

Canonical surface validation temporarily defers overlaps only when both polygon kinds are recognized water surfaces;
land-land and land-water overlaps, coverage, extent, geometry and owner checks remain enforced. The owner authorized
this temporary status while [#676](https://github.com/ivanov-gv/cg-map/issues/676) investigates the water-water check;
restore water-water rejection after that investigation. This does not claim that any water overlap is legitimate.

## Pending reviewed-data updates

The pending-v6 tools operate on a separate staged bundle, never on `data/sources`. Run them from `data/` and pass the
Contracts directory explicitly:

```sh
node tools/validate-pending-data.mjs <pending-directory> --contracts-directory ../packages/contracts
node tools/pending-bundle.mjs <changeset.json> <pending-directory> --contracts-directory ../packages/contracts
node tools/replay-pending-corrections.mjs <pending-directory> --contracts-directory ../packages/contracts
```

Validation requires all 13 canonical v6 documents; only the optional `editor-corrections.json` ledger may be an extra
staged file. The published `canonical-bundle.schema.json` selects each file's own schema, and its registrations must
match both the v6 editor manifest and `editor-layers.json` rules. Validation fails if the registry or a referenced
schema is missing. All schema IDs in the Contracts inventory are registered, including shared schema dependencies.
Transit timing offsets count each served stop-ID occurrence, including repeats, but do not count shaping turns. Source
geometry structure is checked in Node before the GIS batch: allowed geometry types, finite WGS84 positions, required
cardinality, closed polygon rings, and geometryless records only where the file rules allow one. Adjacent repeated
corners and rings that touch at a point are valid source encodings; the Python batch remains authoritative for topology
and ownership, so a self-crossing ring, a hole outside its shell or an ambiguous owner still fails. The GIS checks run
in one batch using `PYTHON` or `python3` with the dependencies in `tools/requirements.txt`. If the default `python3`
lacks Shapely, set `PYTHON` to the Data virtualenv interpreter. Ownership checks stay within their source file, and
cross-file references resolve IDs/kinds without spatial joins. Road restrictions also require a directed same-file
traversal through the ordered `from`, `viaWays`/`viaNodes`, and `to` references. Split road parts join only at exact
source vertices; one-way direction applies, endpoint levels come from a matching junction owner (ground when none is
declared), and `layer` describes the road span and its interior joins. The check does not snap near coordinates, route
through unreferenced roads, or infer cross-file connections. `startNode` and `endNode` are local graph keys, not
required Point features: IDs without a Point are ground-level, repeated IDs must keep one position, and optional
junction Points must match. Unidentified endpoints without a matching junction Point do not connect different ways by
coordinate, though exact same-entity split parts may join. A `viaNodes` ID must resolve to an actual graph vertex.
Applying a v3 changeset records reviewed corrections in that bundle's ledger; replay applies those corrections after a
refresh and leaves the ledger unchanged. Changeset timestamps require valid RFC 3339 dates and timezone offsets. On
replay, a missing deletion target is reported as `upstreamObjectMissing`, while a repeated local deletion remains
idempotent; addition collisions report the domain facts actually overridden. Restored split entities inherit source
memberships from surviving parts, and split edits, deletions, and restorations recompute their shared logical version
over parts. Neither command refreshes sources or publishes a release. Focused checks are
`node --test tests/fact-merge.test.mjs tests/pending-bundle.test.mjs` and
`npx --no-install eslint tools tests eslint.config.mjs`, also from `data/`.

`data/tools/osm_extract/canonical_import.py` is a separate, non-promoting three-document staging tool. It selects OSM
identities and versions from the current reviewed land, water, municipality and protected-area files; records
generated-ocean, coastline-copy and unassigned-water retirements; and accepts explicit same-ID green exclusions and
owner-fact transfers. Its output directory must be empty and under the system temporary directory. The tool validates
the three exact v6 schemas and Data's local geometry checks before writing any candidate or report; a validation failure
returns non-zero without staging files. This partial stage is not a 13-document pending bundle and never adopts sources,
publishes a release or changes the reviewed archive.
