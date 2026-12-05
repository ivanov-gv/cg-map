# Source provenance

`sources/provenance.json` inventories the actual editable layers shipped in this export.
`sources/provenance-legacy.json` preserves the predecessor's metadata; its raster-runtime fields are historical and do
not describe the current application.

The reviewed OSM extract timestamp is 2026-11-20T21:21:21Z. Display geometry remains simplified and rounded, but detail
now covers the whole city within `[19.15, 42.37, 19.34, 42.51]`, alongside countrywide major roads, rivers, canals,
attractions and the country outline. There are 43,978 buildings, 21,229 road features, 612 land features and 1,795 water
features. The land file has 605 extracted green areas, one country outline and six preserved context countries; the
water file has 1,122 polygons (including one derived ocean polygon) and 673 waterway or coastline lines. A
protected-area boundary or `place=locality` tag alone is not published as green cover. Minor stream, ditch and drain
lines are clipped to the detail box; river and canal lines stay countrywide. Unmapped or blank OSM `name` and `name:en`
tags are omitted rather than published as empty strings. The place snapshot has 1,977 entries, including named
standalone OSM points outside building footprints. No source file exceeds 40 MB; the reviewed archive is 23,790,415
bytes.

The current version-2 reviewed source bundle has thirteen GeoJSON files; the frozen version-1 bundle has the original
eight without `building-entrances.geojson` or the later settlement and border files.

The opt-in canonical-v6 assembly is a separate staged input, not a change to this inventory or the current release. Its
bundle manifest hashes the exact validated canonical source bytes; it does not add, replace, or infer provenance. The
explicit canonical archive build records the staged PBF hash, reviewed-source hashes, and canonical document hashes in
its temporary release metadata, and derives its snapshot, coverage, and attribution from the committed provenance. It
does not change this inventory or the reviewed archive for the released v5 model.

The default build continues to use today's reviewed sources, whose producer still emits editor bundle version 3.
Canonical app-data mode without the explicit preview option still copies the existing reviewed archive, which was not
built from the staged v6 bundle.

For the canonical surface candidate, the owner decision on #736 treats the reviewed v5 land outline as the physical land
input and the Natural Earth context countries as separately identified land owners. The original context copies in
`land.geojson` are reported as superseded by `context-countries.geojson`; mapped inland water is subtracted. A one-time
comparison against the pinned PBF coastline used a 50 m buffer in UTM zone 34N. It classified none of the nine remaining
land components as seaward by the nearest directed coastline segment; sampled 60 m seaward segment midpoints were
outside the reviewed land. This screening is not a survey of side changes within a component. Inland land is now stored
separately, and sea is the remaining coverage after land and mapped water. This check does not alter the reviewed inputs
or their provenance.

`sources/inland-land.geojson` is a separately reviewed canonical-stage input, not an adopted v5 display layer. Lead
review decided it on 2026-12-05 for #736: the 30 polygons capture inland coverage missing country/neighbour outlines,
including Kosovo and Natural Earth/OSM border slivers. They were seeded once from the 30 parts of `derived:inland-land`
in the reviewed candidate surface whose SHA-256 is `fd19b4a0bc34f8857e6aa48638dbb5624b8bb27c332936d3528e1853604082d5`;
they retain its source memberships and receive distinct stable local UUIDs. The source is 2,084,862 bytes, SHA-256
`539049b074580ef80a0c620f20117e28d50d11821f329d1f4e7c28f6810b62b9`. This seed does not replace the legacy archive.

Do not regenerate these identities on a normal stage or refresh. To reconsider the source, compare candidate inland gaps
and the stored polygons against the reviewed inputs, review each added, removed or changed geometry and its source
memberships with the owner, retain each unchanged object's UUID, and record the decision, count and source hash here.
Only after that review should the new source be committed and a candidate staged; a disconnected sea blocks staging.

`sources/building-entrances.geojson` is an OSM extract of 157 tagged entrance nodes on or within one metre of a
published footprint, with 28 nearby candidates left unjoined. The refreshed `sources/buildings.geojson` carries 43,978
`building` values, 445 `building:levels`, three `building:material`, one `start_date`, 265 `name`, 142 `roof:levels`,
896 `addr:street` and 1,003 `addr:housenumber` values. Six no-number placeholders were omitted and recorded as
`nohousenumber: "yes"`. A street name joins to a road entity only when case- and whitespace-folded text matches exactly
one connected group of same-named road ways; `addr:streetEntityId` names the group's lowest way ID and
`addr:streetEntityIds` lists its members: 321 joined and 575 did not. There are 1,090 places inside a footprint and 887
outside. Counts per copied tag and entrance kind live in `sources/provenance.json` under `building_details`. No
energy-class field is published: no open OSM source in this extract supports one, and marking that gap here avoids
presenting an inferred value as a source fact.

The land/water-only refresh for issue #326 changed `sources/land.geojson` to 493,167 bytes (SHA-256
`530ad7b2f2fd05eb1a59bd9a8b688b591746f476d2b9ac7733c5da56f6799f36`) and `sources/water.geojson` to 2,097,403 bytes
(SHA-256 `edb1d55efc5c79333cc2c9355cb2ac4bf8a169e473850c56d2f444c452b7f2be`). The buildings, roads, road nodes, turn
restrictions, places, context countries, binary archive and release metadata were not regenerated by that refresh.

`sources/editor-corrections.json` appears once a reviewed changeset has been applied. Shaped by
`packages/contracts/editor-corrections.schema.json`, it records each local correction with its author, reason and full
before and after values. It is what tells a local correction from an imported upstream fact: an edited feature keeps its
upstream attribution, so read the ledger to see what changed locally. Its references are bound to one snapshot and do
not survive a re-extract, which replaces the source files.

`sources/source-corrections.json` records reviewed corrections to raw PBF tag values, bound to an exact source entity
ID, version and raw value. The original value remains in the ledger and correction reports retain both raw and reviewed
values with source lineage. Corrections apply only to matching source facts; missing objects, changed versions or
changed raw values make candidate staging fail rather than applying a stale decision to a different fact.

`sources/green-resolutions.json` records the lead re-review of same-ID green exclusions and owner-fact transfers for
Task #711, bound to the inspected PBF snapshot. Stale PBF bindings, source versions or transferred raw values block the
stage. This ledger is a reviewed input, not a generated candidate or an adoption of the staged data.

`sources/green-area-label-lines.json` stores owner-ID placements derived with the existing long-axis rule from named
green and protected-area owners in a bootstrap canonical `green-areas.geojson` document. The seed clips the derived axis
to its owner and stores the longest in-owner segment. Its provenance records the rule, green-kind list and exact SHA-256
of that bootstrap document; the seed's own byte count and SHA-256 are in `sources/provenance.json`. The importer
attaches each stored line by owner ID, and the canonical schema permits lines on both green and protected-area owners.
The completed stage validates every line against its canonical owner. Regeneration is a reviewed placement change, not
part of a normal stage or data refresh.

`sources/surface-label-points.json` stores one six-decimal pole-of-inaccessibility placement for each named still-water
owner in a bootstrap canonical `surface.geojson` document. For a multipart owner the seed uses its largest polygon part.
The importer attaches each reviewed point by exact owner ID and reports unmatched or ambiguous records; it never
recomputes placements during staging. The seed bytes, count, and bootstrap surface hash are recorded in
`sources/provenance.json`. `tools/seed-surface-label-points.py` records the Shapely `polylabel` rule in the seed and
recreates it from that bootstrap stage; regeneration is a reviewed placement change.

`visibilityLevel` on each place is editorial product metadata from `sources/place-visibility-policy.json`, not an OSM
fact or a measure of significance. `places_facts_sha256` in `sources/provenance.json` covers the snapshot without that
field and still equals the hash of the pre-level snapshot. See the
[data runbook](../docs/runbooks/data.md#place-visibility-levels).

`sources/context-countries.geojson` preserves the supplied Natural Earth public-domain surrounding-country features
independently of extraction. Its features carry `ne:<code>` identities and content-hash versions; the OSM and Natural
Earth licenses remain separate.

The input PBF is not included in Git: it is an external downloadable dataset, not application source. Basemap rebuilding
from the included GeoJSON needs no PBF. This release used the 34,780,415-byte
`https://download.geofabrik.de/europe/montenegro/montenegro-latest.osm.pbf` downloaded 2026-11-21, with SHA-256
`70de54274bad52be8452852995f34280b5cbf37f2bbb207dcf56cb90410a3a5b`; the URL serves changing data. Retain the exact
snapshot outside the repository when a reproducible refresh matters.

`data/tools/extract-osm.py` is now a thin entry point to `data/tools/osm_extract/`, with one module per layer group so
later Features can add their own. A fresh complete extract, label rebuild and archive rebuild were run from the reviewed
PBF before the land/water-only refresh above. Full runs give preserved Natural Earth and ePodgorica snapshots their own
identity namespaces; `--layers` replaces only the named source files. OSM features keep the object's type, ID and
upstream version; clipped or split parts keep one identity and gain `entityPart`. See
[decision 0022](../docs/decisions/0022-extract-source-identity.md) for the constraints behind this design and
[decision 0026](../docs/decisions/0026-extracted-land-and-water-kinds.md) for the published land/water kinds, coastline
placement and ring order. It is not a full OSM semantic/cartographic pipeline; see
[architecture](../docs/system-architecture/architecture.md) before expanding coverage.

Issue #402 adds `sources/protected-areas.geojson` from the same reviewed PBF (`--layers protected-areas`): the four
named protected areas that reach the detail box (`leisure=nature_reserve`, `boundary=protected_area`,
`boundary=national_park`), among them way 28132307, Park šuma Gorica. They are names for the map, not land cover; see
[decision 0036](../docs/decisions/0036-protected-areas-name-the-map-not-land.md).

Issue #405 extracts the `roads` group again from the same reviewed PBF, so that roads stay a graph (see
[decision 0037](../docs/decisions/0037-every-layer-editable.md)): every point that published roads share stays on them,
major roads have their end nodes and levels beyond the detail box, and road nodes and turn restrictions follow the
published roads. It adds `sources/settlement-areas.geojson` (`--layers settlements`): 257 areas from OSM `place` areas
and administrative boundaries of levels 8–10, of which 242 name their settlement.

Issue #489 adds `sources/railways.geojson` from the reviewed PBF (`--layers railways`): 167 features inside the detail
box — 159 `rail` ways, four station platforms (two areas and two lines), one station and two halts, plus one
`disused_rail` way. Active features keep the OSM `railway` value; disused and abandoned features use `disused_*` or
`abandoned_*` kinds selected from `disused:railway` and `abandoned:railway`. Issue #744 regenerated the railway source
from the same pinned PBF dated 2026-11-21, retaining source `bridge`, `tunnel` and `layer` tags on 26, 6 and 34 features
respectively; no railway level is derived. The file is 63,828 bytes (SHA-256
`38fe7f24c98fd7cdf7cad9280704a125a571cc449ade3e7d1d35188fa7391ffa`). Features keep their OSM `node/N` or `way/N`
identity and upstream version. `railway_counts` records one disused way candidate, no abandoned candidates and one
imported disused object; zero counts are explicit. The archive layer carries `kind`, `name`, mapped `name:en` and `ref`.
This step publishes display geometry only, so the staged source stays outside the pinned editor bundle until a later
step defines its editor mode.

Issue #487 adds `sources/bridges.geojson` with one Polygon per crossing: 611 outlines, 332,100 bytes (SHA-256
`741c857076f6bb282271e91f8e60ba92e5bdd05e3e6eef01502acaa4f18cc947`). The `bridges` extraction group finds 12
`man_made=bridge` areas inside the detail box; those features keep their OSM `way/N` or `relation/N` identity, upstream
version and `method: osm`. Most Milenijum is the single OSM relation 3085030, so its four named road ways are not traced
again. `data/tools/seed_bridge_outlines.py` was then run once over the reviewed roads: 689 bridge road features, of
which 35 lie within 1 m of an OSM area, produced 599 traced outlines from the remaining 654 roads. Grouping joins nearby
uncovered roads that share an endpoint or name, or that are walking and cycling kinds, within 15 m; each group is
buffered by 10 m, cleared of OSM outlines with that same 1 m tolerance, simplified by 1 m and rounded to six decimals in
WGS84. Traced features use `derived:bridge-*` identity with a content-hash version, list their `sourceRoadIds` and carry
`method: traced`. Later `bridges` extractions carry those reviewed outlines forward unchanged rather than deriving them
again. Counts and seed parameters live under `bridge_counts` and `bridge_seed` in `sources/provenance.json`; see
[decision 0047](../docs/decisions/0047-bridge-outlines-seeded-once.md). This is display geometry only, so the source
stays outside the pinned editor bundle until a later step defines its editor mode.

Issue #328 adds three OSM-derived sources from the same reviewed PBF: `sources/settlements.geojson` has 4,009 named
place nodes, `sources/border-edges.geojson` has 141 shared boundaries, and `sources/municipalities.geojson` has 26 areas
(25 municipalities and one derived unassigned-water area). Together they are 2,605,818 bytes; counts, byte sizes and
SHA-256 for each file are in `sources/provenance.json`. Settlement properties copy the OSM name, population, capital,
admin level and Wikidata facts, add the `rank` and municipality code, keep the original `node/N` identity, and sort
features by `entityId` then `entityPart`. Suburb, quarter and neighbourhood nodes are limited to the whole-city detail
box; 34 place nodes outside the reviewed country outline were assigned to the nearest municipality, with a maximum
offset of 0.022884 degrees. The fallback is bounded at 0.025 degrees.

Twenty-nine edge features keep an exact `way/N` identity; the other 112 use `derived:edge-<left>-<right>-<n>` and record
their contributing OSM ways. Each shared edge is simplified once, and the municipality polygons are rebuilt in edge
traversal order from those simplified lines. Exterior sides take their authority from OSM coastline or `admin_level=2`
boundary way tags, matched to the reviewed outline within 0.00001 degrees and over 0.1% segment overlap so an endpoint
touch cannot claim an edge; a segment spanning two authorities splits where supported coverage intervals of different
authorities end and begin together. Local border names map to the reviewed context names, and Kosovo is accepted from
OSM ways because it has no Natural Earth context polygon. Territorial-water ways count as `sea`; neighbouring countries
remain context only. The country outline is the coverage authority, and water is not subtracted. Internal gaps above 100
m² and exterior water above 1,000,000 m² stay as derived `unassigned-water` areas; smaller exterior coastline residue is
absorbed into the adjacent municipality with the longest shared boundary, tie-broken by nearest distance and ISO code,
and the published gaps are then recomputed from the filled areas. Each derived area carries sorted
`neighbouringMunicipalities`, traversal-ordered `edges` and a `labelPoint`. Lake Skadar is published as
`derived:unassigned-water-1` with no `ISO3166-2`, and its shoreline and those of its municipal neighbours share one
cleaned six-decimal boundary. The reviewed sources leave 14,815 m² uncovered and 3,048 m² extra, inside the named 20,000
m² and 10,000 m² tolerances. The edge-construction rule is recorded in
[decision 0028](../docs/decisions/0028-shared-border-edges.md), and the current gap partition rule in
[decision 0029](../docs/decisions/0029-derived-unassigned-water-areas.md).

## Bus stops

`data/sources/transport-stops.geojson` contains 719 ePodgorica stops retrieved 2026-10-18 from the public stops/all
endpoint, enriched with route lines from the transit network, side-of-road position from the nearest road, and `name:en`
where a source publishes one. Source IDs and coordinates are retained; each stop carries `stopId`, `name`, optional
`lines` (sorted route numbers serving the stop), optional `side` (`left` or `right` of the nearest road within 30 m),
and optional `name:en`. Domain enrichment updates those properties but keeps the adopted `entityVersion` content token
as the base-revision token, the same rule editor/import edits follow. Its independent provenance JSON records the
endpoint, retrieval time, hash and count. It is a static snapshot, separate from the OSM layers and live vehicles. No
explicit reuse license was found; attribution is retained without assigning MIT or ODbL to this source.

## Transit route patterns

transit-network.json and transit-network.provenance.json are a separately dated public ePodgorica import. They contain
stop coordinates and representative ordered route patterns with relative running times, sampled by
direction/headsign/stop count from weekday, Saturday, and Sunday trips. They are not an exhaustive timetable or service
calendar. Refresh with data/tools/import-transit.py; raw API responses are temporary and excluded from Git. Source URLs,
sampling limits, counts, hash, and license status are recorded.

## Transit routes

`data/sources/transit-routes.json` and `transit-routes.provenance.json` record the published bus lines with their
directions and ordered stops. City routes (network `bus`) come from the ePodgorica data, grouped by real direction
(derived from the `sampleTrip` field: `_AB_` for outward, `_BA_` for return); variants record alternative stop sequences
within the same direction. OSM routes are classified as `bus` or `intercity` by municipality geography: the reviewed
municipalities GeoJSON, or the reviewed PBF when that source is absent, provides every Montenegrin municipality with
`ISO3166-2` starting `ME-`. A route is `intercity` when its first and last stops lie in different municipalities, or
either end lies outside Montenegro; otherwise it is `bus`. Each direction records the ISO codes of its first and last
municipality (`fromMunicipality`, `toMunicipality`). Each OSM relation becomes one direction with `entityId`
(`relation/N`) and `entityVersion`; directions are grouped only by route_master membership, and relations without a
route_master are each their own line. OSM stops carry their node ID, WGS84 position (6 decimals), and name so the file
is usable without the PBF. Route `number` comes from OSM `ref` and is omitted when not published. When an OSM route
shares a number with an ePodgorica city route but lies outside the ePodgorica extent, the OSM number is kept and
uniqueness is validated per network, municipality scope and source.

Build with `data/tools/build_transit_routes.py`. The provenance records each source separately: ePodgorica keeps its own
retrieved time and license status, OSM bus relations are attributed to OpenStreetMap contributors under ODbL 1.0 with
the PBF file name, SHA-256 and replication timestamp, and municipality boundaries are attributed to OpenStreetMap
contributors under ODbL 1.0. The routes file `retrievedAt` is deterministic from input provenance, not copied from a
previous output.

## Building address labels

`building-labels.geojson` recovers published OSM house numbers for the refreshed footprints from the same reviewed
2026-11-20 extract. Its independent provenance file binds 1,207 labels to the new buildings.geojson hash and records
1,003 direct building addresses, 204 node-derived addresses and 43,923 matched footprints. Each label keeps the matched
footprint way ID and OSM way version as its source identity; real way IDs are recovered by exact rounded footprint
matching, and point addresses are joined only through unambiguous node membership or containment. No-number placeholders
and ambiguous joins are excluded. The runtime label layer is bundled for offline use. See
[building numbers](../docs/map-data/building-numbers.md).

## Relief

`contours.geojson`, `summits.geojson`, `slopes.geojson`, `ridges.geojson`, and `canyon-rims.geojson` are derived vectors
rebuilt from pinned inputs; [ADR 0030](../docs/decisions/0030-relief-derived-read-only-sources.md) describes the build,
and [ADR 0037](../docs/decisions/0037-every-layer-editable.md) describes editor corrections. The shared
[contract](../packages/contracts/README.md) owns which rim facts an editor may state; the measured-height decision is in
[ADR 0042](../docs/decisions/0042-one-measured-canyon-rim-height.md). `make -C data build-relief` rebuilds them from the
local Copernicus DEM GLO-30 tiles, the reviewed OSM PBF, and the reviewed `land.geojson` and `water.geojson`. The raster
tiles, PBF and full report are external build artifacts and are not committed; their checksums, the DEM
EULA/attribution, and all output counts, bytes and SHA-256 values are recorded in `sources/provenance.json`.

The current build has 5,411 Montenegro summits (4,542 `ok`, 418 `mismatch`, 451 `missing`), 445 contour lines across 32
levels, 186 slope polygons, 31 ridge lines, and 50 canyon-rim segments across the four river banks. The full report is
written to `.build/relief-report.json`; each summit already carries its `heightCheck`, enclosing contour, DEM facts and
reasons. OSM names and elevations are never overwritten by DEM values. A summit is checked only when both its OSM point
and its published six-decimal coordinate lie inside or on the `kind=country` boundary in `land.geojson`; the report
records 216 summit points rejected by those checks. A mismatch needs a closed contour above OSM height around the summit
or an OSM/DEM difference over 25 m. A missing OSM elevation keeps its DEM facts and is not a mismatch.

A ridge is one simplified, connected `LineString` on the shared boundary between sunlit and shaded slope polygons inside
green areas; pieces under 100 m are dropped. `summit` and `summitName` appear only on a ridge that passes within 50 m of
that summit, and the retired 400 m search radius stays in the relief provenance block as build lineage. Canyon rims are
one `LineString` per retained bank segment with numbered `entityPart` values on one derived river-bank identity. An
unmeasured rim has no height; `relief` in `sources/provenance.json` records the statistic name
`median of sampled bank rise`, pinned inputs, tool hashes, output counts, bytes and SHA-256 values. Measurement rules
live in the [data runbook](../docs/runbooks/data.md#relief-sources), allowed values in `editor-layers.json`, and the
decision in [ADR 0042](../docs/decisions/0042-one-measured-canyon-rim-height.md). River banks are named relative to the
DEM-oriented downstream centreline. The slope builder reads the single `GREEN_KINDS` constant in
`data/tools/relief/derivations.py`, aligned with the land-kind enum. The nine configured kinds are `park`, `garden`,
`woods`, `meadow`, `grass`, `scrub`, `sports`, `cemetery` and `playground`; eight occur in the current `land.geojson`
(`garden` is absent). Green kinds, discovered kinds, minimum slope area, layer sources and the ridge/rim thresholds are
recorded under `relief` in `sources/provenance.json`; relief features carry object facts only. Derived contour, slope,
ridge and rim IDs are deterministic for the pinned inputs but are not stable across a DEM or green-area change. See
[relief sources](../docs/runbooks/data.md#relief-sources) and [data licensing](../docs/map-data/data-license.md).

## Final Epic #322 source counts

Issue #405 extracted the roads again from the same reviewed PBF. These are the reviewed counts and bytes carried into
the release; the hashes of the GeoJSON files remain in `sources/provenance.json` under `layers`, and the separate
snapshot hashes remain in their own provenance files.

| Source file                  | Reviewed count                               | Bytes      |
| ---------------------------- | -------------------------------------------- | ---------- |
| `buildings.geojson`          | 43,978 footprints                            | 14,601,929 |
| `building-entrances.geojson` | 157 entrance nodes                           | 41,359     |
| `building-labels.geojson`    | 1,207 labels                                 | 403,046    |
| `roads.geojson`              | 21,229 road features                         | 7,927,583  |
| `road-nodes.geojson`         | 3,660 signal and crossing nodes              | 665,177    |
| `turn-restrictions.json`     | 286 restriction relations                    | 39,365     |
| `land.geojson`               | 612 areas and outlines                       | 493,167    |
| `water.geojson`              | 1,795 areas, waterways and coastlines        | 2,097,403  |
| `places.geojson`             | 1,977 places                                 | 684,021    |
| `settlements.geojson`        | 4,009 named places                           | 1,102,523  |
| `settlement-areas.geojson`   | 257 settlement areas                         | 792,678    |
| `border-edges.geojson`       | 141 shared edges                             | 624,849    |
| `municipalities.geojson`     | 26 areas                                     | 878,446    |
| `contours.geojson`           | 445 lines across 32 levels                   | 950,066    |
| `summits.geojson`            | 5,411 peaks                                  | 2,030,185  |
| `slopes.geojson`             | 186 polygons                                 | 456,808    |
| `ridges.geojson`             | 31 lines                                     | 19,666     |
| `canyon-rims.geojson`        | 50 segments                                  | 45,434     |
| `protected-areas.geojson`    | 4 named protected areas                      | 39,710     |
| `railways.geojson`           | 167 tracks, platforms, stations and halts    | 62,929     |
| `bridges.geojson`            | 611 bridge outlines (12 OSM, 599 traced)     | 332,100    |
| `transport-stops.geojson`    | 719 stops                                    | 219,913    |
| `transit-network.json`       | 29 routes, 60 patterns, 719 stop coordinates | 76,763     |
| `transit-routes.json`        | 44 lines (42 city, 2 intercity)              | 36,379     |

The archive released from these sources is `montenegro-7c60358ac9961a75.pmtiles`, 23,790,415 bytes with SHA-256
`7c60358ac9961a7534295aa1013be96170642a1967dad35e6471c00197397043`; `release.json` is its checksummed index. Its archive
metadata names every published layer, with fields and zooms from `data/tools/tile-layers.mjs`. The `archive` block in
`sources/provenance.json` records the encoded bytes for each layer in the 0–8, 9–12 and 13–16 zoom bands; land
dominates, with roads, buildings and water next; bridges and railways join relief and road furniture as detail-only
layers. Turn restrictions, transit routes and the full building tags remain source-side because they are topological
relations, ordered stop lists and editor attributes, not display geometry. The archive attribution carries the
Copernicus adapted-product notice required for the DEM-derived layers; see
[data licensing](../docs/map-data/data-license.md).
