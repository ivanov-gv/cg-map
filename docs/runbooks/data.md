# Data contracts and pipeline

## Sources and releases

- Geometry, places, settlements and municipality borders: data/sources/.
- Reviewed counts, SHA-256, snapshot timestamp, coverage: data/sources/provenance.json.
- Place contract: [places.schema.json](../../packages/contracts/places.schema.json).
- Source context: [PROVENANCE.md](../../data/PROVENANCE.md).
- Imagery: [Podgorica sample](../../data/imagery/podgorica/README.md).
- Reviewed basemap: data/artifacts/, selected by release.json with bytes and SHA-256.

make -C data check validates supported geometry structure, WGS84 ranges, polygon closure, place
IDs/names/categories/levels, provenance, and the recorded release checksum. It is not GIS topology validation or a
guarantee that business listings are current. make -C data check-topology adds the Shapely-backed municipality,
shared-edge and settlement checks; make verify PKG=data and make -C data verify run both groups.

## One-time version-5 seeders

Before the version-5 switch (#572), a seeder reads today's `data/sources` and writes only a scratch directory. It never
edits `data/sources`, the bundle version, `check-data` or root `tests/`. Run a seeder once per source shape, review its
counts and output, and leave the scratch file out of Git.

Seed `roads.geojson` from the repository root with:

```sh
node data/tools/seed-v5/roads.mjs .build/scratch/v5-roads --contracts-directory packages/contracts
```

`roads.mjs` reads `roads.geojson`, `road-nodes.geojson`, `turn-restrictions.json`, `land.geojson`,
`settlement-areas.geojson`, `municipalities.geojson`, `provenance.json` and `road-node-decisions.json`. Every way with
the same case- and whitespace-folded name in one settlement forms one street, whether its ways connect or not. A way
with any settlement coverage belongs to the settlement containing the greatest total length of its line, even when more
of the way lies outside settlements; a tie goes to the lexicographically first settlement entity ID. Only a way with no
settlement coverage falls back to the municipality containing the greatest total length; municipality ties use the same
entity-ID ordering. The one UUID v5 rule in `data/tools/seed-v5/street-identity.mjs` hashes that scope's entity ID and
the folded name under its fixed namespace. The roads seeder links every way to that street with `streetEntityId`; each
street also takes a `sha256:` content version. Address producers use the same groups and resolve their point to a
settlement, or to a municipality only outside settlements. A junction without a published node version also takes a
content version. Neither identity merges upstream ways into one entity.

`data/sources/road-node-decisions.json` is the reviewed owner ledger for road-node questions the OSM facts cannot settle
(#515). It is not `editor-corrections.json` and does not change a source snapshot: each entry names one `node/N` with an
`outcome` (`set-junction-level` and an integer `level`, or `omit-from-published-map`), `author`, `reason`, `decidedAt`
and `sourceIssue`. A level decision sets the junction level while every meeting road keeps its own stored end level. An
omission leaves the node out of `roads.geojson` but still lists it under `unconvertedNodes` with the decision as its
reason. Both outcomes appear under `appliedOwnerDecisions`; a level record also names `roadEndLevelsAtJunction` and
`roadsAtDifferentLevel`. A stale node ID, duplicate entry, malformed fact or decision the seeder cannot apply fails the
seed rather than being ignored.

The CLI writes `roads-seed-report.json` beside `roads.geojson`. It prints and records every road node it cannot convert,
with entity ID, kind, position, reason and every stored fact the version-5 file would lose. It also names every stored
value outside the version-5 contract (entity, field and value). Nothing nearby is guessed or substituted. A link names
one `entityId` and resolves to every part carrying it, so a split road still satisfies a rule when any part reaches the
junction: `from`/`to` ends at the via junction and via ways form one chain. File order never picks a part. Nodes with no
road vertex or conflicting road levels keep their reasons in the report; the four nodes the owner decided to leave out
of the published map (#515) stay there with that decision as their reason, not as an open question, and their stored
facts are still named.

The CLI validates the result against `bundleRules["5"].layers["roads.geojson"]` in
`packages/contracts/editor-layers.json` before writing one canonical `roads.geojson`. Focused fixture tests live in
`data/tests/seed-v5-roads.test.mjs` and `data/tests/seed-v5-roads-parts.test.mjs`; `make verify PKG=data` runs them with
the rest of data's checks. `--sources-directory` is for a reviewed fixture run only, never to redirect a seed into
`data/sources`.

## Relief sources

Five vectors are derived from local Copernicus DEM GLO-30 tiles, the reviewed OSM PBF, and the reviewed
`land.geojson`/`water.geojson`. Install the pinned GIS dependencies in a dedicated cache venv, then build with that
interpreter:

```sh
python3 -m venv ~/.cache/cg-map/venv
python3 -m pip --python ~/.cache/cg-map/venv/bin/python install -r data/tools/requirements.txt
make -C data build-relief PYTHON=~/.cache/cg-map/venv/bin/python
make -C data check
```

`make -C data build-relief` (see [ADR 0030](../decisions/0030-relief-derived-read-only-sources.md)) defaults to
`PYTHON=python3` and fails visibly if the chosen interpreter lacks the pinned GIS packages. `make verify PKG=data`
includes GIS-backed Python tests, so run it with the pinned venv on `PATH` (for example
`PATH=$HOME/.cache/cg-map/venv/bin:$PATH make verify PKG=data`). CI installs `data/tools/requirements.txt` and runs
those checks; it does not run the external DEM/PBF rebuild. The builder verifies DEM and PBF SHA-256 values before
deriving anything. `RELIEF_DEM_DIR`, `RELIEF_OSM_PATH`, and `RELIEF_OSM_SHA256` can point a disposable build at another
reviewed snapshot; the committed build records the exact inputs. The raster tiles, PBF and `.build/relief-report.json`
stay outside Git. Outputs are deterministic bytes: run the build twice and compare their hashes before committing a
source change.

Summits are clipped to the `kind=country` boundary in `land.geojson`: both the OSM point and its published six-decimal
coordinate must be inside or on the boundary. A point that rounds across the boundary in either direction is dropped.
Each summit carries `heightCheck`: `missing` when OSM has no elevation, `mismatch` only when a closed contour enclosing
the summit is above OSM height or the OSM/DEM difference exceeds 25 m, and `ok` otherwise. The per-summit result lives
on the feature; the report in `.build` adds the full mismatch list and build inputs. Contours are 20 m apart with 100 m
index lines, one `LineString` per connected line, checked against crossing contours before publication. Each contour
runs with higher ground on its left, judged on the smoothed grid it was traced from, so a label along it reads facing
uphill. `make -C data check` judges every closed contour that has a ring one interval inside it or a summit inside it
(`data/tools/relief-directions.mjs`); lines cut open by the detail area's edge are covered by the builder's test.

Slopes are one `Polygon` per connected light class inside the reviewed green areas. A ridge is the shared boundary
between adjacent sunlit and shaded slope polygons: one simplified, connected `LineString` per boundary, dropping pieces
under 100 m. A summit is linked through `summit`/`summitName` only when the final ridge passes within 50 m of it; an
unlinked ridge has no summit fields. Canyon rims are one `LineString` per segment with numbered `entityPart` values on
one derived identity; gaps under 60 m on one bank are joined before parts under 100 m are dropped. Every rim runs with
its river, the low side, on its right, including a rim drawn in the editor; the nearest centreline of a named river
decides. A rim without a river is not compared with a centreline. Derived IDs are deterministic for the pinned inputs
but are not stable across a DEM or green-area change.

Canyon rims keep only samples where the bank rises at least 8 m above the river surface within 60 m of the channel
(`CANYON_BANK_RISE_METRES` and `CANYON_SEARCH_DISTANCE_METRES` in `data/tools/relief/terrain.py`). The thresholds
exclude ordinary shallow banks; a 30 m DEM cannot reliably separate smaller rises from bank roughness. The join and
minimum-length constants in the same module exist because a 60 m gap is usually one bad pixel or small bend, while a
sub-100 m line after joining reads as speckle. Slope aspect and flat-ground rules live in that module too, with unit
tests run by plain `python3`. Cliff-part selection and height association share the half-search-reach constant, and
height association measures it in metres in both directions, so an east offset and a north offset of the same length are
judged alike. Each finished rim publishes the median of its samples as one whole-metre `height`, rounded with halves
upward; an OSM cliff takes that value only from DEM samples measured beside that cliff part, not from a distant rise
elsewhere on a joined bank, and otherwise carries no height. The statistic and rounding are described by
[ADR 0042](../decisions/0042-one-measured-canyon-rim-height.md). The contract owns which facts an editor may state; see
the [shared contracts](../../packages/contracts/README.md). Green kinds come from the single `GREEN_KINDS` constant in
`data/tools/relief/derivations.py`, aligned with the land-kind enum in `source-land-water.schema.json`; eight of the
nine configured kinds occur in the current `land.geojson` (`garden` is absent). Green kinds, minimum slope area, the
retired ridge radius, layer sources, the ridge/rim thresholds and the height statistic are recorded in the `relief`
block of `data/sources/provenance.json`; features carry object facts only.

Relief files are edited under their own modes; canyon rims allow add, change and delete
([ADR 0037](../decisions/0037-every-layer-editable.md) outcome). `data/tools/editor-bundle.mjs` filters the bundle to
the versioned exact file set in `editor-bundle.schema.json` (version 2: thirteen files), so adding a relief source must
not change browser editing tests. See [data licensing](../map-data/data-license.md) for the required Copernicus
attribution.

## Version-5 shade seed

Issue #490 seeds version 5 once from the reviewed sources; it does not refresh data or change the released bundle. Run
it with the pinned GIS interpreter on `PATH` and give it a directory that is not under `data/sources`:

```sh
PATH=$HOME/.cache/cg-map/venv/bin:$PATH \
  node data/tools/seed-v5/seed-shades.mjs \
  --source-directory data/sources \
  --output-directory .build/scratch/v5-shades \
  --contracts-directory packages/contracts
```

The helper clips each shaded slope to every reviewed green area, unions the clipped pieces, and writes one optional
MultiPolygon `kind: shade` per green area that has shaded area. A shade keeps `entityId` and a content `entityVersion`
and links its green area with `greenAreaEntityId`. Its identity is a deterministic `derived:shade-*` bound to the green
area, not a copy of a source slope or of the green area; merging slope pieces never reuses one upstream identity. A
shade is never outside its green area, and a green area never has two shades. Green areas without shaded slopes produce
no feature, as the contract allows.

Intersection vertices fall off the reviewed six-decimal grid, so `set_precision` rounds the clipped union to the grid
size from `COORDINATE_DECIMALS` in `data/tools/relief/terrain.py`. Green area vertices already sit on that grid, so a
shared border reuses the area's own vertices; the helper applies no inward buffer and does not move a shared edge.
Rounding can push a crossing vertex up to half a grid cell outside the area, so the helper snaps only those escaping
vertices to the nearest covered grid point. Containment is then measured on the serialized geometry that #514 receives:
the published shade must be covered by its green area, with no area tolerance. `GREEN_KINDS` in
`data/tools/relief/derivations.py` is the one green-kind set: provenance must agree with it, and neither the helper nor
the JS CLI derives a second list from land-kind enums.

The report records `geometryPrecision` per shade and in total: the area difference against the exact unrounded clipped
union, and the share of shade boundary length that lies on the green area outline. Both are also printed by the CLI.
Shapely `set_precision`, `unary_union` and `prep`, together with `entity_slug` and `versioned_properties`, do the
geometry and identity work. The JS validator checks source identity, kind, the green-area link, one shade per area and
containment of finished features. It converts the serialized decimal coordinates to one exact integer scale and tests
orientation and ray crossings there, so a shared outline vertex is inside and no outside vertex is; binary distances
would misread some shared vertices after decimal-to-float subtraction. It validates finished geometry rather than
generating any polygon itself.

The output directory receives `shades.geojson` and `seed-v5-shades-report.json`. The report lists input and output
counts by kind, every unconverted item with a reason (sunlit slope, shaded slope outside reviewed green areas, or green
area without shaded area), and `sourceSlopesByShade`: the contributing slope identities and versions keyed by shade
`entityId`. Slope provenance stays out of the features because `surface.geojson` has no such contract field. The CLI
loads version 5 of `editor-layers.json` with `readContract` from `data/tools/contracts.mjs`, then
`data/tools/seed-v5/seed-shades.mjs` checks the surface geometry/kind/link rules, link existence and source identity in
both inputs and output. The module exports `seedShades(sources, options)` for the in-repo #514 step to merge its
returned features into `surface.geojson`; `seedShadesWithReport` also returns the report. These are repository
functions, not npm package exports, because the helper needs the local pinned Python GIS toolchain. Seed output stays in
scratch until a reviewed later step moves it into the version-5 surface; #572 removes the ridge, slope and derivation
sources.

## Version-5 buildings seed

Issue #516 seeds version 5 once from the reviewed sources; it does not refresh data, edit `data/sources`, change the
released bundle, or change the contracts. Run the Node CLI with an output directory outside `data/sources`:

```sh
node data/tools/seed-v5/seed-buildings.mjs \
  --source-directory data/sources \
  --output-directory .build/scratch/v5-buildings \
  --contracts-directory packages/contracts
```

When the version-5 roads seeder output is available, add `--seeded-roads-directory <roads-output-directory>` so street
links are checked against the street objects that seeder writes. Without it, the CLI rebuilds the same local IDs from
today's `roads.geojson`, `settlement-areas.geojson` and `municipalities.geojson`. A building's own address uses its
valid stored `labelPoint`, or an interior representative point of its footprint when it has no usable label point. If
the address comes from a self-POI moved onto the building, it uses that POI's own Point; an entrance also uses its own
Point. `addr:street` is matched only within that point's settlement or, outside settlements, municipality. Every
unmatched address is listed in `report.addressLinks.unlinked` with its entity ID, street name and whether no road has
that name in its scope or the name was found only elsewhere.

One feature is written per convertible building footprint. It keeps `entityId`, `entityVersion` and `entityPart`;
`osm_id`, `footprintIndex` and the old address group copies are omitted. A building keeps its own `addr:housenumber`; a
label contributes `labelPoint` and can add a number the building does not have. When both numbers exist and differ, the
building's value stays and `report.houseNumberConflicts` names the pair with `entityId`, `buildingNumber` and
`labelNumber`. Entrance bearings are seeded from label entrances; buildings have no `labelBearing` in today's sources,
though the contract allows it on them. An entrance without a labelled bearing reuses `entranceBearing()` from
`data/tools/building-entrances.mjs`. A place that is its own building becomes business tags plus `poiKind` and
`iconPoint` on that building, never a second feature. Its retired place identity, version, kind, name and source stay in
`report.poiProvenance`; `category`, `visibilityLevel` and address copies stay out of the feature. Business fields that
need a POI are dropped and reported when the building has no self-POI. A building kind outside the version-5 vocabulary
is reported and omitted rather than guessed at; the report names the exact `editor-layers.json` line whose `building`
enum refuses it.

Every source object that does not keep a same-ID feature is named in `report.inputAccounting.entries`, with its
`entityId`, `outcome`, the destination entity IDs in `into`, and the `reason` it has no separate output. Labels and
self-POIs name the building that stores their facts; a place that is not its own building is omitted by this seed, as
are any building, entrance or label whose target cannot be converted. The report's per-source counts must satisfy
`inputs = sameIdOutput + accounted`, and the CLI prints that reconciliation. No label, POI, building or entrance
disappears from the report without an explanation.

The CLI loads `bundleRules['5'].layers['buildings.geojson']` from `editor-layers.json` through
`data/tools/contracts.mjs`. Validation checks source identity, allowed fields and values, geometry kinds, stored point
containment, entrance-on-outline distance, and links to buildings and streets. Numeric bounds come from the pending
contract, not a copy in the tool, so a changed rule set changes the check. The output directory receives
`buildings.geojson` and `seed-v5-buildings-report.json`, with input hashes, counts, dropped fields, street links, POI
provenance, rebuilt bearings, every unconverted item and its reason, and the contract validation result. Output stays in
scratch until a reviewed later step moves it into the version-5 bundle; #572 removes the superseded entrance, label and
self-POI sources.

## Version-5 surface seed

Issue #514 merges the reviewed sources into one `surface.geojson`; it does not change `data/sources`, the emitted bundle
version, the tile build or the released contracts. Run it with the pinned GIS interpreter on `PATH` and give it a
directory that is not under `data/sources`:

```sh
PATH=$HOME/.cache/cg-map/venv/bin:$PATH \
  node data/tools/seed-v5/seed-surface.mjs \
  --source-directory data/sources \
  --output-directory .build/scratch/v5-surface \
  --contracts-directory packages/contracts
```

The output directory receives `surface.geojson` and `seed-v5-surface-report.json`. The CLI also reads `places.geojson`,
`roads.geojson`, `settlement-areas.geojson` and `municipalities.geojson` for lake POI address links. It loads version 5
of `editor-layers.json` with `readContract` from `data/tools/contracts.mjs`; the seeder checks every feature's kind,
geometry, typed properties, kind-specific requirements, same-file links and source identity, and it calls `seedShades`
from `data/tools/seed-v5/seed-shades.mjs` instead of copying the shade derivation. Shades, water areas and waterway
lines therefore come from the reviewed #490 and #514 procedures, and one surface holds all of their identities.

`lakePoiMatches()` in `data/tools/seed-v5/seed-surface.mjs` is the one lake/POI identity match, shared with the places
seed. A POI that is the same OSM object as a `lake` writes its `poiKind`, every stated contract tag and its stated
`iconPoint` onto that lake; a same-ID POI on another water kind is listed in `report.lakePoiTags.findings`, not written.
A stated `addr:street` resolves to `addr:streetEntityId` through the shared scope-and-name index. The address uses its
point's settlement, or its municipality outside settlements; an unresolved name is listed in
`report.addressLinks.unlinked` with its entity ID, street name and reason. The POI's own identity, version and retired
place fields are not copied. Validation checks the lake POI tag rules and that an icon point lies strictly inside its
lake. If a stated point falls just outside the reviewed, six-decimal outline, the seed moves only that point to the
nearest 1e-7-degree grid point inside the lake, measured in metres, and lists the stated and stored positions in
`report.lakePoiTags.adjusted`; the report also names each written POI and any value the surface rules refused.

Municipalities keep their OSM identity and stored `labelPoint`; neighbour countries come once from
`context-countries.geojson`; the sea keeps `derived:ocean` and absorbs `derived:unassigned-water-1`. Those sources may
overlap along a reviewed border, so `data/tools/seed-v5/surface.py` clips frame owners in order, then nodes every frame
boundary with `unary_union`/`polygonize` and rebuilds each owner from the resulting cells. That makes shared edges
identical on both sides. Where a computed intersection vertex forms a hairpin with an adjacent shared source vertex, the
seeder drops that source vertex from every owner that stores it and keeps the computed vertex: no other vertex moves and
the union stays unchanged. The proof calls `check_pairwise_intersections` and `check_coverage` from
`data/tools/shared_edge_checks.py`, compares the union with the unreconciled frame sources and checks that no stored
segment has more than two owners or a repeated owner on one side. Intersection vertices keep their computed precision:
rounding shared vertices apart would reopen gaps, unlike the shade containment case above.

Green and protected areas store one `labelLine` from `greenAreaLabelLines` in `data/tools/green-area-labels.mjs`, the
same derivation the tile build uses. A multipart area keeps its longest line, because one surface feature stores one
line. Only a polygonal water area of kind `river`, `canal` or `stream` links to a river, stream or canal `LineString` in
the same file, and only when the link is unambiguous: the area's stored name equals an intersecting line's name, or
exactly one such line crosses the area. A shared name stays a link even when other lines cross the area; if several ways
carry that name, identity order picks the stored target without measuring geometry. A lake, reservoir, pond, basin or
generic `water` area is its own object with its own card and never stores `riverEntityId`; the seeder lists none of them
as ambiguous or unlinked. A river area crossed by several lines with no shared name stores no `riverEntityId`, which the
contract permits; the report lists it with every candidate's `entityId`, `name` and intersection length in metres so the
owner can set the link in the Editor. No longest intersection is chosen and no intersection tie is broken. A river area
with no intersecting line also stays unlinked. Coastline lines, the country outline, duplicate `context` features,
border edges and the retired unassigned-water identity are not features of the version-5 surface; the report records
each one with a reason. `derived:ocean` gets a new content version bound to its merged geometry; every other output
feature keeps its source `entityId` and `entityVersion`.

The report lists input and output counts by kind, every unconverted item with a reason, unambiguous river links, each
ambiguous river area with all crossing candidates, counts of river areas linked by name, linked by a single crossing,
ambiguous and unlinked, the frame checks and the contract validation result. The CLI prints those four counts and the
report path. The report stays in scratch until a reviewed later step moves the surface into the bundle;
`data/tests/seed-v5-surface.test.mjs` covers the merge, links, labels, shared frame and CLI guard.

## Version-5 settlements, relief, rims and stops seed

Issue #518 seeds the other four merged files once from today's sources. Run it from the repository root with the pinned
GIS interpreter on `PATH`; `relief-checks.py` needs Shapely to derive contour rings:

```sh
PATH=$HOME/.cache/cg-map/venv/bin:$PATH \
  node data/tools/seed-v5/merged.mjs .build/scratch/v5-merged \
  --contracts-directory packages/contracts
```

`--sources-directory` is for a reviewed fixture run only; the CLI refuses any output path in `data/sources`, including
one reached through a symlink. It writes `settlements.geojson`, `relief.geojson`, `canyon-rims.geojson`,
`transport-stops.geojson` and `seed-v5-merged-report.json` into the scratch directory. The report records input and
output counts by kind, omitted settlements with their lost facts, summit-POI address links, warnings for unsupported POI
facts and canyon rims still written without a river link, applied owner decisions, relief findings, river links,
summit-POI match counts and the contract-validation result. The CLI prints the entity ID and stored name of every
unconverted feature, the entity ID, outcome and settlement target of each applied owner decision, and the report path.
The four files are checked against `bundleRules["5"]` in `packages/contracts/editor-layers.json` before anything is
written.

Settlement points and areas share one file. The reviewed `data/sources/settlement-decisions.json` ledger records the
owner, decision date, source issue and reason for each area; the shared `owner-decisions.mjs` loader also validates the
road-node ledger. Its 14 `new-settlement-point` decisions copy the area's name and the agreed `place`, then link the
area to that point. The point uses Shapely `representative_point()`, the same interior anchor used by
`data/tools/osm_extract/places.py`; the seeder keeps six-decimal coordinates only when the rounded point remains inside
the polygon, otherwise it keeps the exact interior coordinate. A fixed namespace and the area's `entityId` produce its
deterministic `local:<uuid>` UUID v5 in `settlement-identity.mjs`. The new point has no population or other inferred
fact; the seeder sets its `source` to `OpenStreetMap`, while the existing contract requires a source value. The
Perajkovići decision links existing point `node/7067480402` (Perjakovići) instead of creating another point. All 15
decisions are listed in `appliedOwnerDecisions` in the report. A decision for an area missing from its source or a
reviewed link to a missing point fails the seed. Without a reviewed decision, an area with a missing or dangling source
link is omitted and reported. The current source snapshot has 257 areas, all 257 are written, and none remain
unconverted.

An existing settlement point keeps its source name, `place`, population when sourced, source, identity and version;
`rank`, `municipality`, `wikidata`, `capital` and `admin_level` are not version-5 fields. An area keeps only its
identity, version, `kind`, geometry and `settlementEntityId`: a required link to an existing point. Without a reviewed
decision, an area with no `settlementEntityId` or with a link that does not resolve to an existing point is omitted and
reported rather than given an invented identity.

Relief merges contours and summits. A contour keeps `elevation` and its derived identity; `index` becomes a style rule.
A summit keeps `ele` only when OSM states one, and drops `demElevation`, `heightCheck`, `mismatch`, `mismatchReasons`,
`surroundingDemElevation` and `enclosingContourElevation`. `relief-checks.py` reuses the relief builder's
`_contour_rings` and `_enclosing_contour` on the file about to be written, names every summit whose stated height is
below a closed contour that covers it, and reports contour crossings. No source height is edited to hide a finding; the
strict `validateSeededRelief` refuses supplied findings, while the seed keeps writing a structurally valid file and
leaves the findings for the source owner. `summitPoiEntityIds(places, summits)` in
`data/tools/seed-v5/relief-summits.mjs` is the one summit/POI match: the POI is the same OSM entity as the summit. The
relief seed moves those POIs' stated tags, `poiKind` and `iconPoint` onto the summit; the places seeder calls the same
function to drop them from `places.geojson`. `inputs.relief` counts all `places` features and the matched `summitPois`;
`matching` separates matched POIs from those whose tags were moved. A summit address uses the POI's point to resolve its
settlement, or municipality outside settlements, against the shared street identity index. Every unresolved address
appears in `report.addressLinks.unlinked` with its entity ID, street name and reason; no nearby street is guessed.

Canyon rims keep their measured height, bank, method and identity, but replace the `river` text with a `riverEntityId`:
the nearest same-named river, stream or canal line in `water.geojson`, measured in local metres from the rim vertices
and tie-broken by lowest entity ID. Only river, stream and canal lines are valid link targets. An unnamed or unmatched
river is reported as a warning and its rim is written without a link. Transport stops keep their identity, coordinates,
`name`, `name:en` and `stopId`; derived `lines`, `side` and the copied `Feature.id` are dropped. Focused fixture tests
live in `data/tests/seed-v5-merged.test.mjs` and run with the rest of data's checks.

## Version-5 checks and changeset imports

Version 5 is still pending: these tools read and write a reviewed pending directory, never today's `data/sources` or the
version-3 bundle. Check all twelve files named by `bundleRules["5"]` in
[`editor-layers.json`](../../packages/contracts/editor-layers.json) from the repository root:

```sh
PATH=$HOME/.cache/cg-map/venv/bin:$PATH \
  node data/tools/v5/checks.mjs .build/scratch/v5-pending \
  --contracts-directory packages/contracts
```

The pinned interpreter is needed for the relief pass, which reuses `relief-checks.py`; the other rules are structural.
The CLI requires every version-5 file and prints one named problem per failed file check. The library entry point
`checkVersion5Files(files, {contractsDirectory, python})` returns the same problem strings for a supplied file map;
`{requireAllFiles: true}` adds the missing-file checks used by the CLI. The rule definitions stay in
[`editor-layers.json`](../../packages/contracts/editor-layers.json) and the within-file, identity, link and derived-fact
rules in the [shared contracts README](../../packages/contracts/README.md). The surface and buildings seeders call
`checkVersion5Layer` from the same module and record every problem from that audit in their reports; the CLI stays the
publication gate and stops at the first problem in each file. They call the same exact-decimal geometry helpers, so a
seed cannot pass on a looser copy of a rule. Those rules cover field types/presence, identity, cross-file links,
split-object parts, shade containment, equal shared frame borders, summit/contour heights, road junctions and turn rules
via chains, `stopId` uniqueness, buildings and bridges. A seed's own provenance rules, such as refusing a house number
placeholder the pending contract allows, stay beside that seed.

A version-2 changeset follows [`editor-changeset.schema.json`](../../packages/contracts/editor-changeset.schema.json)
and names every base by SHA-256. Apply it from the repository root with:

```sh
PATH=$HOME/.cache/cg-map/venv/bin:$PATH \
  node data/tools/v5/apply-changeset.mjs <changeset.json> .build/scratch/v5-pending \
  --contracts-directory packages/contracts
```

All twelve base hashes must match before any write. Existing objects are named by `entityId` and optional `entityPart`;
route records are named by position. Additions use a changeset `localId`, which the importer replaces with an assigned
`local:<uuid>` stored identity, including in nested link values. The importer refuses a claimed identity, any unapproved
field or operation, and a new rim that states the derived `kind` or `method`; it sets those two facts itself and
recomputes `entityVersion` for added and modified features. `fieldItems` are reported but never written into a source
file. Before writing, the importer checks the whole reviewed file set; writes are staged, and a failed final check
restores every file and names the problem. It refuses any target inside `data/sources`, including one reached through a
symlink.

Focused fixture and importer tests live in `data/tests/v5-checks.test.mjs` and `data/tests/v5-apply-changeset.test.mjs`,
with fixtures in `data/tests/fixtures/v5-checks/`. `make -C data verify` runs both with the pinned GIS interpreter on
`PATH`. For a real-seed review, collect `roads.geojson`, `surface.geojson`, `buildings.geojson`, `settlements.geojson`,
`relief.geojson`, `canyon-rims.geojson` and `transport-stops.geojson` from their seed directories into one pending
directory and run the CLI there; `places.geojson` comes from the places seed described below. A `shades.geojson` seed is
checked as part of `surface.geojson`, not as a twelfth bundle file. The files without a seed remain reported as missing;
`checkVersion5Files` with `requireAllFiles: false` checks only the files that exist. The seeders and the CLI do not edit
those files to hide a finding.

## Version-5 places seed

Issue #517 seeds `places.geojson` once from today's sources; it does not refresh data, edit `data/sources`, change the
released bundle or change the contracts. Run the Node CLI from the repository root with the version-5 buildings seed
output available. The output directory must be scratch, never `data/sources` or the buildings output:

```sh
node data/tools/seed-v5/seed-places.mjs \
  --source-directory data/sources \
  --output-directory .build/scratch/v5-places \
  --contracts-directory packages/contracts \
  --seeded-buildings-directory .build/scratch/v5-buildings
```

The CLI reads `places.geojson`, `roads.geojson`, `settlement-areas.geojson`, `municipalities.geojson`,
`summits.geojson`, `water.geojson` and the seeded `buildings.geojson`. It writes one Point feature per POI that stays a
place. A POI that is its own building is already stored as business tags plus `poiKind` and `iconPoint` on that
building: `buildingSelfPoiEntityIds()` from `data/tools/seed-v5/seed-buildings.mjs` identifies it, and the places seed
leaves it out. A POI that is the same OSM entity as a summit is left out too; `summitPoiEntityIds()` from
`data/tools/seed-v5/relief-summits.mjs` is the one match. A POI that is the same OSM entity as a `lake` is identified by
the shared `lakePoiMatches()` from `data/tools/seed-v5/seed-surface.mjs` and is left out; the #514 surface seed writes
its stated tags, `poiKind` and `iconPoint` onto that lake instead of keeping a second feature. A same-ID POI on another
water kind stays a place because the surface contract allows lake POI fields only on `lake`. Stand-alone POIs and POIs
inside another building remain in `places.geojson`, and every `buildingEntityId` must name a building in the seeded
file.

A retained POI keeps its source identity, version, part, geometry and contract-allowed facts. `category`, `id`,
`visibilityLevel`, `addr:street` and `source` are not version-5 places fields and are not copied; `visibilityOverride`
is copied only where the reviewed visibility policy states one. `addr:streetEntityId` comes from the shared street
identity index, matching the POI point's settlement or its municipality outside settlements. `report.addressLinks`
accounts for every source POI, including POIs moved to buildings, relief or surface; `outputs.withStreetLink` counts
only links written on retained places. A name with no road in that scope, or a name found only elsewhere, is listed with
its entity ID, street name and reason; no link is guessed.

Before writing, the seeder loads `bundleRules['5'].layers['places.geojson']` from `editor-layers.json` through
`readContract` in `data/tools/contracts.mjs`. Validation checks source identity, Point geometry, allowed and required
properties, duplicate identities, and that every building and street link reaches a target in the named seeded file. The
output directory receives `places.geojson` and `seed-v5-places-report.json`. The report holds source hashes and
input/output counts, every moved POI with its destination and reason, dropped fields, matched/unlinked address links,
and the contract validation result. `inputAccounting.entries` names every source POI without a same-ID output, so
`inputs = sameIdOutput + accounted`; an unbalanced seed fails rather than quietly dropping a POI. The CLI prints those
counts and the report path. Output stays in scratch until a reviewed later step moves it into the bundle. Focused
fixture tests live in `data/tests/seed-v5-places.test.mjs` and run with the rest of data's checks.

## Archive layers

`make -C data build-data` encodes one vector layer per published source. `data/tools/tile-layers.mjs` is the single
definition of each layer's source, fields and zoom ladder; the builder emits it to `.build/tiles/layer-metadata.json`,
and `data/tools/pack.py` writes that table as the archive's `vector_layers` metadata. Do not add a second hand-written
layer list to the packager. The builder derives one field that no source stores: `roads.inGreenArea` is `true` for a
walking path whose midpoint lies inside a green land area (`data/tools/green-areas.mjs`, green kinds from the relief
build parameters), so a style can draw park routes apart from city footpaths. The `green_area_labels` layer is derived
too: one line along the long side of each named green area, from its smallest enclosing rectangle
(`data/tools/green-area-labels.mjs`), for the area's name, plus one per named protected area whose name no green area
already shows.

| Layer             | Source file                                         | Zooms                                         | Fields                                                                                                                        |
| ----------------- | --------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| land              | `land.geojson`                                      | 0–17                                          | `kind`, `name`, `name:en`, `destination`                                                                                      |
| water             | `water.geojson`                                     | 0–17                                          | `kind`, `name`, `name:en`, `tunnel`                                                                                           |
| roads             | `roads.geojson`                                     | 0–17                                          | `kind`, `name`, `name:en`, `bridge`, `tunnel`, `layer`, `oneway`, `pathClass`, `lit`, `startLevel`, `endLevel`, `inGreenArea` |
| railways          | `railways.geojson`                                  | 12–17                                         | `kind`, `name`, `name:en`, `ref`                                                                                              |
| bridges           | `bridges.geojson`                                   | 12–17                                         | `kind`, `name`, `method`                                                                                                      |
| buildings         | `buildings.geojson`                                 | 13–17                                         | `kind`, `building:levels`                                                                                                     |
| contours          | `contours.geojson`                                  | index 12–13, all lines 14–17                  | `elevation`, `index`                                                                                                          |
| slopes            | `slopes.geojson`                                    | 12–17                                         | `aspect`                                                                                                                      |
| ridges            | `ridges.geojson`                                    | 14–17                                         | `sunlitSide`, `shadedSide`, `summitName`                                                                                      |
| canyon_rims       | `canyon-rims.geojson`                               | 13–17                                         | `river`, `bank`, `height`, `width`                                                                                            |
| summits           | `summits.geojson`                                   | named 9–12, all 13–17                         | `name`, `name:en`, `ele`, `demElevation`, `heightCheck`                                                                       |
| protected_areas   | `protected-areas.geojson`                           | 10–17                                         | `kind`, `name`, `name:en`                                                                                                     |
| green_area_labels | `land.geojson`, `protected-areas.geojson` (derived) | 13–17                                         | `name`, `name:en`                                                                                                             |
| settlements       | `settlements.geojson`                               | capital/city 5, town 8, village 11, others 13 | `name`, `name:en`, `rank`                                                                                                     |
| borders           | `border-edges.geojson`                              | 6–17                                          | `left`, `right`                                                                                                               |
| municipalities    | `municipalities.geojson`                            | 8–17                                          | `name`, `name:en` (label point, not the polygon)                                                                              |
| road_nodes        | `road-nodes.geojson`                                | 16–17                                         | `kind`, `name`                                                                                                                |
| entrances         | `building-entrances.geojson`                        | 16–17                                         | `entrance`, `ref`, `level`, `door`, `wheelchair`                                                                              |

The table lists the fields written into tiles, not every source tag. Index contours start at zoom 12 and all contour
lines at 14; named summits start at 9 and minor ones at 13; settlement ranks enter at 5, 8, 11 and 13. Paths and
footways stay hidden below zoom 14. Turn restrictions and transit routes are topological relations and ordered stop
lists, not display geometry, so they stay JSON sources. Full building attributes stay in the source for the editor;
tiles carry only `kind` and levels.

Change a source in this table, or a field or zoom rule, and rebuild the archive before reviewing the release. The build
reports encoded bytes per layer and zoom band; if the release exceeds 45 MB, raise the relevant minimum zoom or simplify
that layer rather than dropping its metadata. Archive acceptance checks the zooms and fields against the same definition
in `tests/integration/archive-layers.test.mjs`.

A rebuild writes a new content-hash archive and `data/artifacts/release.json`. Review `.build/tiles/layer-stats.json`
and that release file, update the `archive` block of `data/sources/provenance.json` to match, and remove the superseded
`.pmtiles` from `data/artifacts` in the same change. `make -C data check` compares the reviewed archive with those
facts.

## Railways

`railways.geojson` comes from the reviewed PBF with `--layers railways`; that partial run replaces only this source and
its layer checksum and lifecycle counts in provenance:

```sh
python3 data/tools/extract-osm.py <reviewed-pbf> --root . --layers railways \
  --source-url https://download.geofabrik.de/europe/montenegro/montenegro-latest.osm.pbf \
  --source-date 2026-11-21
```

Inside the detail box the extractor publishes `railway=rail|narrow_gauge|light_rail` lines, station and halt nodes from
`railway=station|halt`, and platform ways selected from `railway=platform` or `public_transport=platform` with
`train=yes`. Disused and abandoned objects keep their status in the published kind, and provenance records candidate and
imported counts for both states, including zeros. Features keep their OSM identity and version. The source is staged
display geometry: it is not in the version-2 editor bundle until a later step adds an editor mode.

## Bridges

`bridges.geojson` has one Polygon per crossing. Refresh the OSM `man_made=bridge` areas with the reviewed PBF; the
partial run replaces only this source and its layer checksum and OSM area count in provenance:

```sh
python3 data/tools/extract-osm.py <reviewed-pbf> --root . --layers bridges \
  --source-url https://download.geofabrik.de/europe/montenegro/montenegro-latest.osm.pbf \
  --source-date 2026-11-21
```

The extractor keeps reviewed traced outlines from the staged source, so this command never re-derives them. Trace a
newly covered road set only as a deliberate seed step after reviewing the OSM output and the roads it does not cover:

```sh
python3 data/tools/seed_bridge_outlines.py --root .
```

The seed groups uncovered bridge roads within 15 m when they share an endpoint or name, or either is a walking or
cycling kind. A road within 1 m of an OSM outline counts as covered: the OSM area and the road line are simplified and
rounded independently, so a sub-metre gap is not a second bridge. It buffers each uncovered group by 10 m, removes OSM
outlines with that same 1 m clearance so no traced deck overlaps a mapped one, then simplifies by 1 m and rounds to six
decimals. Each traced outline records its source road IDs, uses `derived:bridge-*` identity with a content-hash version,
and is marked `method: traced`. OSM areas keep `method: osm` and their OSM identity. Review the counts in
`bridge_counts` and the parameters in `bridge_seed` in `sources/provenance.json`, then rebuild the archive because the
geometry changed. See [decision 0047](../decisions/0047-bridge-outlines-seeded-once.md). Like railways, this source is
staged display geometry outside the pinned editor bundle until a later step defines its editor mode.

The pre-push hook runs the checks selected from the pushed refs, with no browser suites and `make check` as the
fail-safe; `make test-e2e` is an optional local check for iterating. A PR merges only when its tests pass on GitHub: its
PR run (`CI gate`), or a `workflow_dispatch` of the pipelines `make ci-plan BASE=origin/main` selects, on the branch:
[the rule](../../.github/TESTING.md).

## Place-only edits

Edit data/sources/places.geojson, review attribution and place count in provenance, then assign levels and record the
reviewed change:

```sh
node data/tools/apply-place-visibility.mjs --contracts-directory packages/contracts --update-provenance --accept-new-facts
make -C data check
```

The data tools take the shared contracts directory from their caller; the published data package does not contain it.
The web build incorporates the new directory and regenerates offline manifests in dist/web. Do not regenerate vector
tiles for a place-only change. If changing release-level timestamp/coverage deliberately, regenerate
data/artifacts/release.json with node data/tools/finalize-archive.mjs as well.

## Place visibility levels

[Stable POI visibility](../ui-ux/features/poi-visibility.md) gives each place a fixed level. The zoom table is
[place-visibility.json](../../packages/contracts/place-visibility.json). Assignments live in
data/sources/place-visibility-policy.json, separate from OSM facts. Precedence is active ID override, kind rule,
category default, then `fallbackLevel`. Places with a missing kind take the fallback. See
[ADR 0027](../decisions/0027-place-categories-and-standalone-points.md) for which OSM kinds are extracted and which are
excluded as category gaps.

To change an assignment, edit the policy, then:

```sh
node data/tools/apply-place-visibility.mjs --contracts-directory packages/contracts --update-provenance
make -C data check
```

Then review density on real data. From apps/web, this saves screenshots at every threshold to test-results/:

```sh
POI_DENSITY_SCREENSHOTS=1 npm run test:e2e -- --grep 'density review'
```

The command only writes `visibilityLevel`. `places_facts_sha256` in provenance hashes the snapshot without that field,
so a level change cannot hide a coordinate or attribute change. With `--update-provenance`, the command refuses changed
facts unless you also pass `--accept-new-facts` after reviewing them. Without that flag it leaves provenance alone, and
`make -C data check` fails until levels, policy, and provenance agree.

Place facts include `name`, `name:en`, `name:sr-Latn`, `phone` (from `phone` or `contact:phone`), `website` (from
`website` or `contact:website`), `email` (from `email` or `contact:email`), `opening_hours` (OSM format), `wheelchair`,
`addr:street`, `addr:housenumber`, `level`, `cuisine`, `wikidata`, `wikipedia`. The `contact:*` keys normalise onto the
plain key only when the plain key is absent. Standalone points (historic, tourism, amenity, and `man_made=tower` or
`man_made=lighthouse`) receive `standalone: true` when not inside a building footprint.

Each override needs `id`, `level`, `reason`, `active`, and `provenance` (`basis`, `reviewedBy`, `reviewedAt`). Unknown
or duplicate IDs and unsupported levels are rejected. Level 1 is reserved for editorially reviewed places in the sights
category; kind and category rules cannot assign it. `basis: "commercial"` entries must stay `active: false`: paid
placement is not part of this release.

data/tools/extract-osm.py replaces places.geojson and then reapplies the policy, so overrides survive an import. An
override whose place disappeared stops that step with an error. `--source-url` and `--source-date` are required on every
run, including partial ones, so provenance records the exact reviewed input. The `--layers` groups are `buildings`,
`roads`, `water`, `land` (land.geojson, including its country geometry), `borders` (border-edges.geojson and
municipalities.geojson), `settlements`, `places`, `protected-areas` (protected-areas.geojson), `railways`
(railways.geojson), and `bridges` (bridges.geojson); each group replaces only its own source files. A partial run must
use the PBF whose SHA-256 is in provenance.json; a different input fails and asks for a full extract. The `buildings`
group writes both `buildings.geojson` and `building-entrances.geojson`, and supplies footprint geometry to a `places`
group in the same run for its `buildingEntityId` joins. Run both groups together when refreshing either side of that
join; this Feature does not refresh places, so the published snapshot has no such joins. A `borders` run uses reviewed
`land.geojson` as its country outline; a `settlements` run uses reviewed `municipalities.geojson` to assign each point.
Run them together when refreshing either source. `context-countries.geojson` is a preserved input to the land and water
layers, refreshed only on a full run. Fix the policy, then review the new facts as above.

The extractor applies the reviewed visibility policy without updating provenance, so `make -C data check` fails when an
import changes place facts. Review the diff and then pass `--accept-new-place-facts` to a new extract, or run the
place-only command above with `--update-provenance --accept-new-facts`. Never pass that flag just to turn a check green.

## Building attributes and entrances

The reviewed extract copies OSM building tags into `buildings.geojson`, folds only case and whitespace when joining
`addr:street` to a connected group of same-named road ways, names the group's lowest way ID in the legacy
`addr:streetEntityId` field, lists its members in `addr:streetEntityIds`, and records no-number placeholders as
`nohousenumber: "yes"`. These source join hints remain for the existing extractor/check-data contract; version-5 seeders
ignore them and recompute links from the address name, settlement/municipality geometry and the address point. It also
writes `building-entrances.geojson`, the OSM entrance nodes near published footprints. It can add `buildingEntityId` to
places inside those footprints when the `places` group is refreshed with `buildings`; this Feature keeps the reviewed
places snapshot from the branch below, so no published place carries that join. The version-2 editor bundle lists the
new entrance, settlement, municipality and shared-border files; the editor corrects them
([decision 0037](../decisions/0037-every-layer-editable.md)) and still accepts a version-1 bundle with the original
eight files. The separate `entrances` array in `building-labels.geojson` remains the runtime arrow/label format and is
not generated from this source file. See [building addresses](../map-data/building-numbers.md),
[decision 0023](../decisions/0023-osm-building-source-details.md) and
[decision 0024](../decisions/0024-editor-bundle-versions.md).

Review the counts in `provenance.json` under `building_details` and the footprint SHA-256 in
`building-labels.provenance.json` after any building or place extraction. `make verify PKG=data` compares the reviewed
counts and footprint SHA-256 in its data tests; `make -C data check` validates source structure, hashes, and that every
legacy street join lists every published road with the same name, with its lowest way ID as the representative.
Version-5 street objects use settlement-scoped identities instead. A geometry change still needs the full archive
rebuild below; an attribute-only refresh leaves tile geometry unchanged and needs no archive rebuild.

## Settlements and shared municipality edges

The `settlements` and `borders` groups write `settlements.geojson`, `settlement-areas.geojson`, `border-edges.geojson`
and `municipalities.geojson` from the reviewed PBF. Refresh them with a full extract or the named `--layers` groups. The
editor corrects them with changesets, and a refresh keeps those corrections with `make -C data reapply-corrections`. The
shared-edge construction and simplification rule are recorded in
[decision 0028](../decisions/0028-shared-border-edges.md); the current gap partition rule is in
[decision 0029](../decisions/0029-derived-unassigned-water-areas.md).

```sh
python3 data/tools/extract-osm.py <reviewed-pbf> --root . --layers borders settlements \
  --source-url https://download.geofabrik.de/europe/montenegro/montenegro-latest.osm.pbf \
  --source-date 2026-11-21
make -C data check-topology
make verify PKG=data
```

The topology command checks polygon validity, zero-area pairwise intersections, land coverage, polygon reconstruction
from traversal-ordered edge references, edge use from both sides, settlement counts, the derived-water kind and the
combined 5 MB budget. Exterior sides come from matched OSM coastline or `admin_level=2` way tags, with over 0.1% segment
overlap so an endpoint touch cannot claim an edge; a boundary chain splits where supported coverage intervals of
different authorities end and begin together. It compares the published area union with the country outline without
subtracting water: internal gaps larger than 100 m² and exterior water larger than 1,000,000 m² remain
`unassigned-water` areas, while smaller exterior residue joins the adjacent municipality with the longest shared
boundary (nearest distance, then ISO code, on ties). Published gaps are recomputed after that fill, and Lake Skadar and
its municipal neighbours share a cleaned six-decimal shoreline. Remaining slivers are measured in local square metres,
and the check fails above 20,000 m² uncovered or 10,000 m² extra. On the reviewed 2026-11-21 extract it reports 25
municipalities, one unassigned-water area, 141 edges, 4,009 settlements, 14,815 m² uncovered and 3,048 m² extra. The new
sources are not inputs to the tile builder, so their first release did not change the reviewed archive; a refresh of
land, water, roads or buildings still follows the rebuild path below.

## Editor changesets

The [source editor](../../apps/editor/README.md) exports changesets; only the data-owned importer writes sources:

```sh
make -C data apply-changeset CHANGESET=/absolute/path/to/changeset.json
git diff data/sources
make -C data check
```

The importer checks everything before the first write: version, fingerprints, allowed operations and values, geometry
and joins. It then stages its writes, and restores the reviewed files if the final data check fails. It never commits. A
version 2 changeset names objects by entity ID, so it applies after other objects of the file changed; an object that
changed itself is refused by name. A feature index (routes, version 1) needs the exact base file. A level edit becomes a
policy override, so regenerating levels keeps it. Each change is recorded with its author, reason and both values in
data/sources/editor-corrections.json; see [provenance](../../data/PROVENANCE.md). New objects keep their
`local:<uuid v4>` ID, get a `sha256:` base version and claim nothing the rules do not list; a new place also takes the
contract's local source value. An edit or deletion that would replace or remove a commercial override is refused by
name: review it in the policy first. Field items in a changeset (sketches, notes, deletion marks) are counted and left
there.

Label positions, street joins, slope areas, rim lengths, summit checks, contour direction, ring order and provenance
follow from the edits and are computed by the importer. After border, coastline or country edits also run
`make -C data check-topology`.

After a fresh OSM extract, put the reviewed corrections back and read what it reports:

```sh
make -C data reapply-corrections
```

An edit wins over upstream for exactly what it changed. The report names objects that are gone and facts that upstream
changed too.

The command says whether a tile rebuild is needed. POI and label changes follow the source validation and web-build
path; geometry changes need an intentional `make -C data build-data` and a release review. A drawn road changes the
display map only, not external car or foot routing.

## Place fixture

The small approved fixture is data/tests/fixtures/podgorica-places.geojson. Keep expected behavior explicit when
changing it. Browser tests also exercise the actual reviewed archive and imagery.

## Green areas and water extraction

The `land` layer publishes named kinds and the OSM tag that selected each one. When an object carries several candidate
tags, the first rule in `data/tools/osm_extract/land.py` wins. Only a land-cover tag creates a feature: a protected-area
boundary or `place=locality` alone is not green cover. Named protected areas (`leisure=nature_reserve`,
`boundary=protected_area`, `boundary=national_park`) go to their own `protected-areas.geojson` instead, from the
`protected-areas` extract group: a park forest such as Park šuma Gorica is named only there, over unnamed woods. A
meadow or grass area gets `destination: true` when it is named, is mapped as a common (`leisure=common`), or contains a
named place, POI or peak node in the detail box. Green multipolygons keep their holes.

The `water` layer publishes lake, river, reservoir, pond, basin and generic water areas. River and canal lines stay
countrywide; stream, ditch and drain lines are clipped to the detail box and gain `entityPart` when clipped. Waterway
and coastline features retain upstream node order; `name` and `name:en` are copied only when mapped and nonblank, while
`tunnel` and `intermittent` are copied when mapped. Coastline lines are features in `water.geojson`, not a separate
source file, and consumers exclude them from the waterway stroke so the ocean fill shows the shore. The derived
`derived:ocean` polygon is still computed from the reviewed land outline and the OSM coastline.

Extracted green and water polygons are written with counterclockwise exteriors and clockwise holes. Preserved country
and context outlines keep their source winding. `make -C data check` enforces the shared kind enums, requires `osmTag`
on extracted features, and checks new property shapes and generated ring order.
`tests/integration/land-water-kinds.test.mjs` also checks that those enums stay in step with the editor rules, shared
fill expression and web selection fallbacks; run it with `make verify PKG=tests`. After changing extraction rules, run:

```sh
python3 -m unittest discover -s data/tests -p 'test_osm_extract.py'
make -C data check
make verify PKG=tests
```

A refresh that changes geometry also follows the intentional
[rebuild and release procedure](#geometry-edits-or-refreshes).

## Geometry edits or refreshes

`make verify PKG=data` and `make -C data build-data` need the pinned Python packages in `data/tools/requirements.txt`
(`pmtiles`, `shapely` and `osmium`). Use a virtualenv:

```sh
python3 -m venv .venv
. .venv/bin/activate
python3 -m pip install -r data/tools/requirements.txt
```

When the system Python has no `ensurepip`, create the environment without it and install into that interpreter:

```sh
python3 -m venv --without-pip .venv
python3 -m pip --python .venv/bin/python install -r data/tools/requirements.txt
. .venv/bin/activate
```

CI installs the same pinned requirements before running `make verify PKG=data`; tests are never skipped when `osmium` is
absent.

### Full OSM refresh

Keep the exact PBF outside Git. From the repository root, with the virtualenv active:

```sh
python3 data/tools/extract-osm.py /path/to/montenegro-2026-11-21.osm.pbf \
  --root . \
  --source-url https://download.geofabrik.de/europe/montenegro/montenegro-latest.osm.pbf \
  --source-date 2026-11-21 \
  --source-timestamp 2026-11-20T21:21:21Z \
  --detail-bbox 19.15 42.37 19.34 42.51
python3 data/tools/build-building-labels.py /path/to/montenegro-2026-11-21.osm.pbf
make -C data build-data
make -C data check
```

The extractor computes all outputs before replacing reviewed files. It applies the existing visibility policy but does
not accept changed place facts: review the diff, then either rerun the extract with `--accept-new-place-facts` or follow
the place-only procedure above. Only that deliberate review may update the place provenance hashes. Omit
`--source-timestamp` when the PBF header carries its replication time, and omit `--detail-bbox` for the reviewed box.

For a reviewed partial refresh, add the same required source options and restrict the run, for example
`--layers buildings roads`. It must use the PBF hash already in provenance.json; a different input is refused. Without
`land` in the selection, water's ocean polygon is recomputed from the reviewed land.geojson rather than a fresh country
outline. Finish with `make -C data build-data` when geometry changed, then the same checks.

make -C data build-data clips/encodes MVT into .build/tiles, packages PMTiles into data/artifacts, and writes
checksummed release metadata. It can create about 230K temporary files and need around 1 GB of space. It does not
deploy. Upstream extraction replaces snapshots rather than merging local corrections. Preserve original inputs outside
Git and provenance before refreshing. Do topology checks with GIS tooling. Data producers must not import UI/backend
implementation.

## Transit stops and routes

`data/sources/transport-stops.geojson` enriches the ePodgorica stop snapshot with route lines, side-of-road position,
and `name:en` (where published). `data/sources/transit-routes.json` records every bus line with its directions and
ordered stops. City routes (network `bus`) come from ePodgorica; OSM routes are classified as `bus` or `intercity` by
municipality geography: the PBF provides every Montenegrin municipality as a `boundary=administrative`, `admin_level=6`
relation with `ISO3166-2` starting `ME-`. A route is `intercity` when its first and last stops lie in different
municipalities, or either end lies outside Montenegro. Each direction records `fromMunicipality` and `toMunicipality`
ISO codes.

To refresh after updating transit-network.json or the OSM PBF:

```sh
make -C data transit-routes
make -C data check
```

The tools are `data/tools/enrich_stops.py` (enriches stops) and `data/tools/build_transit_routes.py` (builds routes).
They require the Python venv with osmium and shapely: `~/.cache/cg-map/venv/bin/python`. Each OSM relation becomes one
direction with `entityId` and `entityVersion`; directions sharing OSM `ref` are grouped into one line. OSM stops carry
their node ID, WGS84 position, and name so the file is usable without the PBF.

Current artifacts are committed for convenient clean-checkout builds. Move large/frequent releases to immutable artifact
storage when needed; local tooling is not a production archive retention policy.
