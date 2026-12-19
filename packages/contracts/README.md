# Shared contracts

Published formats shared by data producers and application consumers. Changes require producer and consumer review; see
[ownership](../../docs/system-architecture/ownership.md).

This folder is a published GitHub Package, `@ivanov-gv/map-contracts`. Its schemas, editor rules, fixtures, proto files
and `package.json` are exported; consumers import them by package path and pin an exact release such as `0.1.0`. The
repository version stays `0.0.0-dev` and is not an npm workspace, so it can never satisfy a pin. Merging a contract
change publishes a dev package; a [release](../../docs/runbooks/release.md#releasing-map-contracts) promotes it without
rebuilding. Data validation reads HEAD sources against HEAD contracts, and `tests/` reads HEAD through one helper by
default; a release run points that helper at the exact package being promoted.

At released versions, `places.schema.json` defines the published place feature: a stable nonempty string identity,
nonempty name, supported category, WGS84 longitude/latitude point, and a visibility level. Optional facts include `kind`
(OSM tag value), `standalone` (true when not inside a building), `name:en`, `name:sr-Latn`, `phone` (normalised from
`contact:phone`), `website` (normalised from `contact:website`), `email` (normalised from `contact:email`),
`opening_hours` (OSM format), `wheelchair`, `addr:street`, `addr:housenumber`, `level`, `cuisine`, `wikidata`,
`wikipedia`. The data validator enforces this contract and directory-wide uniqueness. Integration tests check that web
categories agree with it. See [ADR 0027](../../docs/decisions/0027-place-categories-and-standalone-points.md) for which
OSM kinds are extracted and which are excluded as category gaps.

The unreleased canonical owner source schemas (`places-v2.schema.json`, `buildings-v2.schema.json`,
`surface.schema.json`, `green-areas.schema.json`, and `relief-v2.schema.json`) and matching v6 editor rules
(`editor-layers.json` bundleRules["6"]) preserve `cuisine` as an unbounded scalar string. A previous `maxLength: 128`
constraint rejected genuine OSM values exceeding 128 characters, including the 131-character value on node/11016474949
La Parisienne. Removing the unsupported limit restores prior source semantics: values pass through unchanged, without
truncation, splitting, or ad-hoc caps. Non-string values remain rejected, and cuisine remains limited to genuine POI
role owners. This is a source-contract regression fix, not a data correction.

The canonical places v2 schema also permits an optional `iconPoint` for area-shaped POIs. The producer preserves the
reviewed v5 Point position when place normalization retains the area's Polygon or MultiPolygon geometry; it never
calculates an icon position from that geometry. Version 6 editor rules allow this stored position on place features.

At released versions, `place-visibility.json` (shape in `place-visibility.schema.json`) is the one level-to-zoom table.
Level 1 appears earliest; levels are consecutive and zooms strictly increase, so eligibility is cumulative. The producer
requires a valid `visibilityLevel` on every published place. A consumer may read a missing value as
`legacyFallbackLevel`, but must reject a present invalid value rather than treat it as high priority. The web build
copies this file into its offline shell. Neither side keeps its own copy of the thresholds. Version 5 keeps the per-kind
defaults as a display rule and stores only a POI's `visibilityOverride`.

Breaking changes follow [decision 0039](../../docs/decisions/0039-strong-foundation-before-v1.md). This package is a
contract boundary, not a place for miscellaneous shared implementation helpers.

At released versions, `stops.schema.json` defines static stop snapshot features. Preserve upstream stopId as feature id;
IDs must be unique within the collection. Names are nonblank, coordinates are WGS84 longitude/latitude within
Montenegro. Each stop may carry optional `lines` (sorted route numbers serving the stop), `side` (`left` or `right` of
the nearest road), and `name:en` (only where a source publishes it). data/tools/check-data.mjs enforces these rules and
provenance integrity; browser acceptance verifies selection and offline rendering. Version 5 drops `lines`, `side` and
the legacy feature id. The pending canonical version 6 represents bus stops as place entities with ePodgorica source
memberships rather than a separate stop file.

At released versions, `transit-routes.schema.json` defines the published bus route network: version, retrieval time,
source, and an array of routes. Each route has an optional number and optional name, a network type (`bus` for city
lines, `intercity` for OSM intercity routes), optional colour (hex format), and ordered directions with stop IDs. City
routes use ePodgorica stop IDs; intercity routes use OSM node IDs (`node/N`). Each OSM direction records
`fromMunicipality` and `toMunicipality` (ISO3166-2 codes like `ME-16`) so the consumer can see which Montenegrin
municipality each end serves. The producer validates that city route stops exist in the stops file and that stop `lines`
match the routes. Intercity routes carry OSM relation identity and version.

`transit-network.schema.json` describes the published version-1 representative bus network: source date, a stop-ID
dictionary (names and WGS84 coordinates), and forward ordered stop IDs with equally sized monotonic relative seconds per
pattern. The producer validates referenced stops, coordinates, bounds and provenance. It contains no service calendar or
claimed departure predictions. Consumers must label suggestions and waiting-time limits; see
[routing](../../docs/ui-ux/features/routing.md).

Version 5 keeps `transit-routes.json` and `transit-network.json` in their released shape and validates them with
`transit-routes.schema.json` and `transit-network.schema.json`: routes keep their direction identity, variants and
endpoint municipalities, and patterns keep the network's stop dictionary, names, coordinates and sample provenance. The
transit structure under [ADR 0049](../../docs/decisions/0049-data-stored-as-shown.md), including what the Editor edits,
is still open in [issue #527](https://github.com/ivanov-gv/cg-map/issues/527). Version 5 therefore offers no
transit-network edit operations; routes keep their released editing rules. Version 5 changes only stops:
`transport-stops.geojson` drops `lines`, `side` and the legacy `Feature.id` copy, while each stop keeps its `entityId`
and `stopId`. Released city-route stop checks stay in data; version 5 adds no cross-file transit check.

Version 6 replaces that transit shape with normalized records. `transit-routes-v2.schema.json` defines separate line,
direction, variant and timing records; stop IDs are place entity IDs in `places.geojson`. The standalone
`transport-stops-v2.schema.json` remains for Web's current stop-view contracts but is not part of the canonical v6
bundle. Those Web schemas migrate separately under [issue #890](https://github.com/ivanov-gv/cg-map/issues/890).
`transit-network.json` is also absent. The
[pending version 6](#pending-version-6-source-lineage-fact-patches-and-normalized-transit) section states the rules.

`vehicles.schema.json` defines the live vehicle feed: route and position per vehicle, the check time, stale flag and
source. The upstream has no vehicle IDs, GPS times or heading. `bearing` (degrees from north) with `heading: "movement"`
is optional: the Go server adds it once a vehicle has moved between its checks; services/transit-relay does not.
Consumers validate both fields together and must not present a missing bearing as known.
fixtures/vehicle-direction-cases.json defines the movement rules; the Go producer and the browser tracker both test
against it.

`proto/cgmap/live/v1/live.proto` defines the ConnectRPC `LiveService`: `Watch` sends the complete live state on connect
and after every change, replacing the previous state each time. Vehicle positions are offsets from `starts_at`, and
vehicle and car-park data are trusted only until their respective `trusted_until`; an unset part cannot be trusted.
`SubmitReport` accepts unchecked ePodgorica reports from the home server. `vehicles.schema.json` remains the vehicle
feed contract.

`map-changes.schema.json` defines the list of map tiles that changed between two published map versions, naming
`changed` and `removed` tile ids. Each version id is the archive file name from release.json without `.pmtiles`.

`building-labels.schema.json` defines a house-number label anchored inside a reviewed building polygon. Actual OSM way
IDs identify footprints; footprintIndex is a revision-bound array reference tied to the buildings SHA-256, never a
stable identity. The current tile producer generates building feature IDs from the same footprint indices; archive
acceptance verifies ID and location correspondence for every numbered footprint. Consumers join polygon clicks by this
revision-bound index rather than visible label hits. Address source IDs are retained. The producer validates containment
(excluding holes), uniqueness, nonblank numbers, no-number placeholders, and source/provenance integrity. Labels do not
imply complete address coverage. The 335 `address_sources` references are provenance of the derived
`building-labels.geojson` itself: they go with that file when version 5 retires it, not onto buildings or entrances.
They stay in the last published `data/sources/building-labels.geojson`, beside `building-labels.provenance.json`, so a
later export can still read the address node a label came from.

At released versions, `buildings.schema.json` defines OSM building footprints with copied `building`, `building:levels`,
`building:material`, `start_date`, `name`, `addr:street`, `addr:housenumber` and `roof:levels` tags. A house number that
only says "no number" is omitted and replaced by `nohousenumber: "yes"`; the placeholder list comes from the editor's
`addr:housenumber` rule. `addr:streetEntityId` is added only when case- and whitespace-folded `addr:street` matches
exactly one connected group of same-named published road ways (ways sharing an end node). It names the group's lowest
way ID, and `addr:streetEntityIds` lists every way in that group; an unmatched name or several disconnected groups has
no join field. Street folding never transliterates or removes punctuation. Its `addr:housenumber` placeholder rule is
identical to the building-label rule, and a data contract test keeps the two copies in step. There is no energy-class
property: no open OSM source supports one. Version 5 keeps the street link but drops the name-derived join, moves labels
onto the building and business POIs onto the object itself.

At released versions, `building-entrances.schema.json` defines `building-entrances.geojson`: one adopted point feature
per OSM `entrance=*` node on or within one metre of a published footprint in the detail box. Its `entrance`, `ref`,
`level`, `wheelchair`, `door` and `addr:*` values are copied from the node; `buildingEntityId` points at the containing
building's source identity. The existing `entrances` array inside `building-labels.geojson` remains the runtime
arrow/label format; this file is the OSM-derived source; an entrance added in the editor has a `local:` identity.

At released versions, a place whose point lies inside a published building footprint also carries `buildingEntityId`,
the footprint's source identity. Overlaps resolve to the smallest containing footprint, then the lowest entity ID; a
point outside every footprint has no such field. Version 5 makes it an owner-set link with an existence check only.

`proto/cgmap/transport/v1/transport.proto` defines the read-only ConnectRPC transport service and version-1 vehicle
messages. It adds a typed RPC interface without changing `vehicles.schema.json`. Direction message presence separates
unknown headings from a known northbound bearing of zero; check time is not GPS time and there is no stable vehicle ID.
The backend generates and commits its bindings; generated-client tests cover producer mapping, protobuf/JSON roundtrips,
stale/error semantics and compatibility with the shared GeoJSON snapshot. The browser continues using GeoJSON until an
explicit UI migration. See [backend generation and API usage](../../services/backend/README.md#protobuf-transport-api).

`make verify PKG=packages/contracts` checks these files only. When a contract changes, CI also runs each producer's and
consumer's own pipeline.

At released versions, `roads.geojson` carries OSM road attributes copied from the source: `bridge`, `tunnel`, `layer`,
`oneway`, `access`, `motor_vehicle`, `foot`, `bicycle`, `maxspeed`, `surface`, `lit`, `sac_scale`, `smoothness`,
`parking:left`, `parking:right`, `parking:both`, `parking:lane:left`, `parking:lane:right`, `parking:lane:both`,
`junction`, `ref`, and `name:en`. Walking routes get a computed `pathClass`. `main`: footway unless its surface is
explicitly unpaved, and paved pedestrian, cycleway, or path. `trail`: track, bridleway, any way with `sac_scale`, or
path with an explicitly unpaved surface. A path without surface and without `sac_scale` is unclassified; unknown surface
is not treated as unpaved. Roads are a graph: two roads join where they share a point on the same level. Each real OSM
end records its junction and level (`startNode`/`startLevel`, `endNode`/`endLevel`); roads that end at one junction end
at one place. The level of an end is that of its junction: the level of a road that passes through it, otherwise the one
nearest to the ground of the roads that end there. Along a road its level is the `layer` tag as an integer, default 0; a
bridge without it is +1 and a tunnel −1. A part created by clipping keeps the pair only at its original OSM ends. A
junction that came from the editor has a `local:` ID. Version 5 stores streets, junctions and turn rules as objects in
this file instead of deriving end levels or keeping a separate restrictions file.

At released versions, `road-nodes.geojson` contains OSM nodes with `highway=traffic_signals`, `crossing`, `stop`,
`give_way`, `mini_roundabout` or `turning_circle`, in the detail area and on published roads beyond it. Nodes added in
the editor have a `local:` identity.

At released versions, `turn-restrictions.json` records `type=restriction` relations between published roads, with their
OSM identity, `restriction` value, `from`/`to` roads and optional `via` junctions or roads. A road or junction is named
by its OSM number, or by its `local:` ID when it came from the editor. Every reference resolves in `roads.geojson` or
`road-nodes.geojson`. It is not GeoJSON because restrictions are topological relations, not geometries.

At released versions, `settlement-areas.geojson` holds the area of a settlement where one is mapped;
`settlementEntityId` names the settlement, which has at most one area. Version 5 merges the two files.

`editor-bundle.schema.json` defines the editor's source bundle: one filename, byte size, feature count and SHA-256 per
source file. Versions 1 and 2 described the original eight and thirteen OSM files, but no consumer reads those manifests
now. Version 3 includes every file of an object on the map, including `transit-routes.json` and
`turn-restrictions.json`, whose records count as features without geometry. Version 4 adds `bridges.geojson` and
`railways.geojson` but leaves out derived `slopes.geojson`, so it declares 23 source files. Version 5 declares the
agreed data model in twelve files: `surface.geojson`, `roads.geojson`, `buildings.geojson`, `places.geojson`,
`settlements.geojson`, `relief.geojson`, `canyon-rims.geojson`, `transport-stops.geojson`, `transit-network.json`,
`transit-routes.json`, `bridges.geojson` and `railways.geojson`. Every version lists each filename exactly once: a
duplicate or missing entry is invalid. Versions 1–5 were released and are frozen. The producer and Editor still write
and read version 3, versions 3 and 4 remain readable, and the Editor reads version 5. Versions 1 and 2 have no readers
and are no longer accepted under [decision 0039](../../docs/decisions/0039-strong-foundation-before-v1.md). Version 6 is
a pending declaration, not an emitted bundle: it contains the exact 12-file canonical model, including independent
administrative and green-area files, and no `transit-network.json`. The Editor first pins that release and reads version
6, then data seeds the new files once from today's data and emits it. Data-owned assembly preserves bytes, and the
Editor verifies every listed file. It is built into dist/editor only. See
[decision 0024](../../docs/decisions/0024-editor-bundle-versions.md),
[decision 0037](../../docs/decisions/0037-every-layer-editable.md),
[ADR 0048](../../docs/decisions/0048-ridges-are-drawn-slopes-derived.md) and
[ADR 0049](../../docs/decisions/0049-data-stored-as-shown.md).

The released `0.2.0` package added version 4: bridge outlines, railway tracks, platforms and stations, and owner-drawn
ridges. Its `bridges.geojson` rule allows Polygon add, modify and delete; `name` and `name:en` are editable text, while
`kind`, `method`, `osmTag` and `sourceRoadIds` keep only the values the reviewed source uses. The seed provenance from
[ADR 0047](../../docs/decisions/0047-bridge-outlines-seeded-once.md) is not re-derived or invented: `method` is `osm` or
`traced`, an OSM outline carries `man_made=bridge`, and a traced outline names sorted source road IDs. The
`railways.geojson` rule allows Point, LineString and Polygon add, modify and delete, matching the geometries the
reviewed source stores. `name`, `gauge` and `ref` are editable text; `kind` and `osmTag` keep only the values the source
uses, and `osmTag` is add-only provenance. The `ridges.geojson` rule allows LineString add, modify and delete. `kind` is
`ridge`, and `summit` and `summitName` stay optional together when a summit is linked. That version has no
`sunlitSide`/`shadedSide`: all 31 ridges stored the same `south` and `north` text, and the sun's direction belongs to
the derivation, not to each stored line. Those rules remain in the shared file while versions 3 and 4 remain readable.

## Version 5: the agreed data model

Version 5 was published in `@ivanov-gv/map-contracts` `0.3.1`, and its bundles and editing rules are frozen. The model
is the owner's 2026-11-27 decision in [ADR 0049](../../docs/decisions/0049-data-stored-as-shown.md) and issues
[#514](https://github.com/ivanov-gv/cg-map/issues/514) to [#518](https://github.com/ivanov-gv/cg-map/issues/518).

An object is stored as it is shown, with one `entityId` and no copy of it in `osm_id`, `id` or `footprintIndex`. No
source stores a derived value: new structures are seeded once from today's map, and a value the sources do not have
stays absent. The build publishes stored features into tile layers, cut and simplified per zoom, and copies stored or
linked values; it computes no new value. Style rules read only a feature's own properties, such as a contour every 100 m
drawn bold, a POI's icon from its kind, a settlement's size from `place` and `population`, and a road from its type,
`layer`, `bridge` and `tunnel`. OSM's shape is converted only at its boundary: the import groups and links what OSM
splits, and the export writes OSM's form back. Shared edges are the one stored fact repeated in two polygons; same-file
edits move both, and a check keeps them equal.

### Files and their within-file checks

The released rule shape cannot require a property for one kind, limit one kind's geometry or limit the kind or role of a
link target. Version 5 declares `requiredForKinds`, `allowedForKinds`, `requiredWithAny` and `requiredWithAnyForKinds`,
and may set `exclusiveMaximum` for a number. The last conditional key holds `kinds` and `any`, so a fact shared with
non-POI features does not require a POI kind on them: an entrance keeps its `level` and `wheelchair` without a
`poiKind`, while a building, summit or lake with the same tags has one. A layer's `geometriesForKinds` names the
geometry types a kind takes in each role; a property's `allowedGeometryRole` restricts it to one of those roles, and
`referenceKinds` restricts a `reference` target to the named kinds in a role. Validation and geometry checks still
belong to data's `check-data`, which its importer runs on every changeset; consumers implement the keys in their own
steps. Where that matters, the table names the rule the data step adds. Every file also keeps the
[source-identity rules](#source-entity-identity): one identity per object, unique in its file unless split into parts.

| File                      | Holds                                                                                                                                                                                                                                                                                                                                                                        | Checks inside that file                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `surface.geojson`         | Municipalities with `labelPoint`, neighbour countries, the stored sea polygon, land cover, shades, protected areas, water areas and waterway lines. `kind` lists every stored kind; `limitedKinds` only lets the frame's kinds be modified.                                                                                                                                  | Municipalities, neighbours and the sea tile the frame with no gaps or overlaps; shared edges are equal; a shade is a MultiPolygon inside one green area, at most one per area, optional; `geometriesForKinds` makes a river, canal or stream area a Polygon or MultiPolygon and its line a LineString; a river, canal or stream area links a river, stream or canal line with `riverEntityId`; waterway lines are valid and `intermittent`/`tunnel` are typed; a lake carrying a POI has its `iconPoint` inside; green and protected areas keep a stored, movable `labelLine`, and municipalities keep a stored `labelPoint`. The sea keeps `derived:ocean` as its identity and absorbs the area previously stored as `derived:unassigned-water-1`; the separate unassigned-water identity is retired. A green area's `destination` is an owner-set boolean, not a nearby-object computation. The country outline, duplicate neighbour countries, coastline lines, `edges`, `neighbouringMunicipalities` and border `left`/`right` are gone, and the ocean is no longer derived as a separate step. |
| `roads.geojson`           | Road ways with stored `pathClass`, no-geometry `street` objects with one stored name, `junction` Points only where a level, crossing, signal or turn restriction is stated, and `restriction` Points at their junction. A street may carry an optional `settlementEntityId` linking it to a settlement in `settlements.geojson`; streets outside every settlement have none. | A junction Point lies on a road point; joins are exact; roads meeting at one junction share its `level`; no feature means ground. `junctionKind` keeps the reviewed subtype: `crossing`, `give_way`, `mini_roundabout`, `stop`, `traffic_signals` or `turning_circle`. A restriction's `from`, `to`, `viaNodes` and `viaWays` resolve to road or junction objects in this file. A road's `streetEntityId` names a street in this file; a road split copies it to both parts and never stores a street name itself. `inGreenArea`, `startLevel`, `endLevel` and `turn-restrictions.json` are gone. Uniqueness: one street per `(settlementEntityId, normalized name)`. Normalized = existing case + whitespace fold, no transliteration, no punctuation removal. Unscoped streets (no `settlementEntityId`) are unique per normalized name among unscoped streets. This uniqueness rule is not expressible in JSON Schema and is enforced by the producer.                                                                                                                                           |
| `bridges.geojson`         | Polygon deck outlines; `sourceRoadIds` is provenance, not a link.                                                                                                                                                                                                                                                                                                            | Decks are valid and do not overlap.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `railways.geojson`        | Tracks, platforms and stations.                                                                                                                                                                                                                                                                                                                                              | `kind` fits the geometry.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `buildings.geojson`       | Building Polygons with addresses, `labelPoint`/`labelBearing`, business tags and `iconPoint` when the building is the POI, and entrance Points that require `buildingEntityId` and keep their displayed `labelBearing`.                                                                                                                                                      | An entrance lies on its building's outline and names a building in this file; label and icon points lie inside the building. `poiKind` holds the POI's kind from the places vocabulary whenever an `iconPoint` or business tag is present, and a building with `poiKind` stores `iconPoint`; entrances keep `addr:city`, `addr:postcode`, `addr:flats` and `addr:floor`. An address links its street with `addr:streetEntityId`. The version-5 `building` enum keeps the reviewed OSM values, including `grandstand`. `osm_id`, `footprintIndex`, `building-labels.geojson`, `building-entrances.geojson` and the street-name copy are gone.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `places.geojson`          | Stand-alone POIs and POIs inside another object, with the owner-set `buildingEntityId` link and an optional `visibilityOverride`.                                                                                                                                                                                                                                            | Typed tags are valid; a POI's shown level is its override or the kind's default in the policy table. A POI that is a building, summit or lake lives on that object with its tags and `iconPoint`, so one card opens for both outline and icon. `id`, `category`, the per-POI `visibilityLevel` copy and the street-name copy are gone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `settlements.geojson`     | Settlement points and settlement areas.                                                                                                                                                                                                                                                                                                                                      | The settlement Point or area-only Polygon/MultiPolygon owns required `name`/`place` and optional `name:en`, `population`, `source`, and copied source facts `wikidata`/`capital` (strings) and `admin_level` (integer); a linked area carries only its required `settlementEntityId` and never copies owner facts. A settlement has at most one area. `rank`, `municipality` and `settlement-areas.geojson` are gone; rank is a style rule on `place` and `population`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `relief.geojson`          | Contours with required `elevation`, and summits with `ele`, name and POI tags with `iconPoint` when a summit is the viewpoint.                                                                                                                                                                                                                                               | Contours never cross, and a summit is higher than the contours around it. A summit that is a POI keeps its `poiKind` and `iconPoint`; only a contour states `elevation`. `index`, `demElevation`, every height-check field, `contours.geojson` and `summits.geojson` are gone; a summit without an OSM height omits `ele` rather than storing null.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `canyon-rims.geojson`     | Rims with owner-painted `height` and `width`, their `bank`, and a `riverEntityId` link.                                                                                                                                                                                                                                                                                      | Height is 0–2600 m and width is 0–2000 m; `lengthMetres` and the river's text name are gone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `transport-stops.geojson` | Stops with a unique `stopId` and name.                                                                                                                                                                                                                                                                                                                                       | `stopId` is unique in the file; `lines` and `side` are gone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `transit-network.json`    | Released representative network: a source-keyed stop dictionary with names and WGS84 coordinates, and patterns with stop IDs, offsets and `sampleTrip` provenance.                                                                                                                                                                                                           | The released `transit-network.schema.json` shape stays: each stop has one name and position, and data checks equal-length offsets that start at zero and never decrease. Pattern stop IDs stay in this file's dictionary; version 5 adds no cross-file stop check, and transit rules follow #527. Version 5 has no edit operations or editable network properties.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `transit-routes.json`     | Released routes with ordered directions: city stop IDs, genuine turn points, and embedded OSM intercity stops with their identity, version and endpoint municipalities.                                                                                                                                                                                                      | The released `transit-routes.schema.json` shape stays, including direction identity and variants. A referenced stop ID exists in `transport-stops.geojson` (see the cross-file checks below); no stop fact is invented for an embedded intercity stop.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

The field pattern for a version-5 link is `node/N`, `way/N`, `relation/N` or `local:<uuid>`; `reference` in
`editor-layers.json` names the file that holds the target. `position` is a WGS84 longitude/latitude pair and `positions`
is a line of them. Version 5 keeps a municipality's `name`, `name:en`, `ISO3166-2`, `population` and `labelPoint`; a
neighbour country keeps only `name`; the sea has no editable property beyond its geometry and locked identity. No
version-5 rule has `minzoom`: no current source stores it, and zoom is a style choice.

### Version 5 identity

Every version-5 object has exactly one `entityId`; its namespace is the one in the
[source identity table](#source-entity-identity), including OSM, `derived:`, `ne:`, `epodgorica:` and `local:`
identities. It has no `osm_id`, `id`, `footprintIndex` or other copy of that identity. The one exception is a feed
stop's `stopId`, kept beside `epodgorica:<stopId>` as the key the released transit files use until #527 decides the
transit structure; version 6 drops that duplicate, because `sourceMemberships` already names `epodgorica:<stopId>`. A
link names that one ID: `startNode`, `endNode`, `viaNodes` and `viaWays` on roads, `streetEntityId` on a road,
`addr:streetEntityId` on buildings, entrances and POIs, `buildingEntityId` on a POI or entrance, `settlementEntityId` on
an area, `greenAreaEntityId` on a shade and `riverEntityId` on a rim or water area.

A new structure is seeded once and keeps the identity of the object it came from. A contour keeps its
`derived:contour-*` identity from today's contour file, because upstream has no contour object. A traced bridge deck
keeps its `derived:bridge-*` identity, while an OSM deck keeps its OSM identity. A Natural Earth frame feature keeps its
`ne:<code>` identity. A feed stop keeps its `epodgorica:<stopId>` identity and its `stopId` as the key the released
transit files use; both name one stop. Multipart features are the only case where one `entityId` appears more than once
in a file: a clipped or split object, or a DEM-cut canyon rim split into bank segments, repeats that ID with distinct
`entityPart` numbers. Two objects never share an identity, and a separate object never uses `entityPart`; merging two
upstream objects into one identity is forbidden. An OSM refresh merges into these stored identities instead of replacing
them with fresh upstream objects.

`editor-layers.json` is versioned by the bundle version that loads it. The top-level rule set is the frozen set for
readable bundle versions 3–4. While the producer still emits version 3, it keeps released-only properties such as
places' `category`, `visibilityLevel` and `addr:street`, settlement `rank`, `municipality` and `minzoom`, roads'
`startLevel`, `endLevel` and `pathClass: main`, stops' `lines` and `side`, and summits' `minzoom`. `bundleRules["5"]` is
the complete rule set for released version 5 and lists exactly the version-5 model's fields above. `bundleRules["6"]` is
the complete rule set for pending version 6 and reflects its separate canonical owners. `canonical-bundle.schema.json`
maps each of the 12 filenames to that file's source schema by `$ref`; the bundle manifest, registry and editing-rule
keys are checked together. Version 6 allows `highway` on place and green-area POIs, and the version-3 changeset admits
only those 12 files. `transit-routes.json` adds `records` for `line`, `direction` and `variant` and leaves
`timingProfile` read-only. In `places.geojson`, `name` is optional when upstream publishes none and `stopId` is absent
because its `epodgorica:<stopId>` identity already lives in `sourceMemberships`; `transit-network.json` has no entry.
The `version` inside a rule set is the editing-rules format version (2), not the bundle version; the key names the
bundle version. An Editor that loads a bundle must select the rules for that bundle version — `bundleRules[version]`
when present, otherwise the top-level set — and validate and export every edit with the selected set. It must not apply
released-only top-level fields to versions 5 or 6. This contract step states that requirement; the Editor's own step
implements it.

### Links across files

Following a link is the only computation allowed across files, and data adds only these existence checks:

- `addr:streetEntityId` on buildings, entrances and POI features names a `street` object that exists in `roads.geojson`;
- `buildingEntityId` on a place names a building that exists in `buildings.geojson`; on an entrance the target is in the
  same file, checked by the rule above;
- `riverEntityId` on a canyon rim names a river object that exists in `surface.geojson`; on a river, canal or stream
  area it names a river, stream or canal LineString in the same file;
- `settlementEntityId` on a street names a `settlement` object that exists in `settlements.geojson`;
- every `stopId` named by a released city direction exists in `transport-stops.geojson`; an embedded OSM intercity stop
  keeps its own identity and is not a `stopId` reference. The check is existence-only: the stop file may hold stops no
  route names. Network patterns keep their released within-file dictionary check; version 5 transit rules follow #527.

A road's `streetEntityId` is a within-file link to a street in `roads.geojson`, not a cross-file check; so are
`startNode`, `endNode`, `viaNodes`, `viaWays`, `from`, `to` and a restriction's `via` targets. `settlementEntityId` on a
settlement area and `greenAreaEntityId` on a shade are checked inside their own file; they are not cross-file rules. A
cross-file check confirms only that the target exists. It never checks geometry, point-in-polygon membership or a copied
value; a surface water-area link is checked inside `surface.geojson` and does state its target kind and line geometry.
The build and the Editor may follow a link to copy a displayed value, such as a street name onto its roads or a river
name onto an area card, but neither stores that copy as a source fact.

Each rule set in `editor-layers.json` (shape in `editor-layers.schema.json`) lists what each bundled file allows:
operations, geometry types, properties with their types and limits, kinds, the level reserved for landmarks, placeholder
values and the source value of a new place. The schema gives the top-level set and each versioned set the same shape, so
a consumer validates the selected object the same way. Anything unlisted is locked, which preserves unknown fields,
attribution and identity. `limitedKinds` narrows kinds that are derived or only frame the map; `derivedGeometry` marks
shapes the editor computes from another edit; `addOnly` values become identity once written; a label's located
`entrances` may only move with their building. New rule keys in the pending set are `requiredForKinds`,
`allowedForKinds`, `requiredWithAny`, `requiredWithAnyForKinds`, `exclusiveMaximum`, `geometriesForKinds`,
`allowedGeometryRole` and `referenceKinds`; they declare the version-5 per-kind, conditional, geometry, role and
numeric-range checks that data adds to `check-data`, and consumers implement them in their own steps.
`editor-changeset.schema.json` defines the export. Version 2 names an existing object by `entityId` (and `entityPart`)
with a fingerprint and full before/after features; a new object keeps its `local:` ID as its entity ID. `featureIndex`,
bound to one snapshot, remains for routes and for version 1. Version 3, the version-6 export, drops `featureIndex`,
keeps those stable references and requires `recordKind` on a `transit-routes.json` add so one identified record array
receives the new object; `editor-changeset-v3.schema.json` states it. `fieldItems` carry rough work from the field,
which the importer never writes. Canyon rims accept add, change and delete: a new rim may state optional whole-metre
`height` and `width`. At released versions the build measures height and the owner paints width; in version 5 the rim
stores its own height and width. Width is the horizontal distance seen from above, from the rim to the slope foot, in
whole metres, and no edge has one until then. An omitted width means `0 m`, a vertical edge. The height range is a
contract limit because a sampled value outside it is a bad build, not a missing measurement. Width runs from `0` to
`2000` m because zero is a real edge and a local canyon is far below two kilometres wide; a larger typed value is a
units or typing mistake ([ADR 0044](../../docs/decisions/0044-owner-painted-canyon-width.md)). `method` is not editable.
At released versions `river` is text and `bank` is locked; version 5 replaces the text with the `riverEntityId` link
above and states `bank`. The importer assigns its `local:` ID, `canyon-rim` kind and `editor-drawn` method, and refuses
a changeset that states those derived facts. At released versions it also assigns `lengthMetres`, computes label
positions, street joins, measures, summit checks, contour direction and provenance, so a changeset never carries them;
an added label states `buildingEntityId` instead of `footprintIndex`. In version 5 those values are stored facts or link
copies as described above. `directions` is the released route shape: an ordered list of city stop IDs, genuine `{turn}`
points and embedded OSM intercity stops; network patterns keep their released stop-ID lists and numeric offsets, which
data validates within the network file. The Editor has no transit-network edit operations, and transit rules follow
[issue #527](https://github.com/ivanov-gv/cg-map/issues/527). `fixtures/editor-geometry-cases.json` and
`fixtures/editor-property-cases.json` define the geometry and property rules; the editor and the importer both test
against them, and tests/integration/editor-changeset.test.mjs runs one's output through the other.
`editor-corrections.schema.json` defines the ledger of what was applied, replayed over a fresh extract. For files with
editable kinds, `properties.kind` repeats `editableKinds`, so an edit can neither remove a published kind nor invent
one; in version 5, `surface.geojson` and `relief.geojson` repeat every editable kind plus each kind narrowed through
`limitedKinds`, and that union is the whole enum.

At released versions, `relief.schema.json` describes the published contour, summit, slope, ridge and canyon-rim
properties. Features carry object facts only: no per-feature `source`, green-kind list, minimum area, ridge radius or
other build parameter. Those values live in the `relief` block of `data/sources/provenance.json`, together with layer
sources, and the full build report stays in temporary `.build/relief-report.json`. The data validator checks the
recorded green kinds against this contract's land-kind enum and the discovered kinds against `land.geojson`. Contours,
ridges and canyon-rim features are `LineString` features; slopes are derived `Polygon` faces cut from green areas by the
stored ridges. A ridge is one stored `LineString` fact, seeded once from the DEM on 2026-11-27 and not rebuilt by later
runs; it lies inside one green area and its ends meet that area's outline or another ridge. A green area without ridges
stays one flat colour. A summit link and name stay with a ridge only when a summit is within 50 m of the line. Derived
ridge/slope/contour/DEM-rim IDs are deterministic for pinned inputs but are not stable across a DEM or green-area
change. Summit `heightCheck` is `missing`, `mismatch` or `ok`: a mismatch needs a closed contour above OSM height around
the summit or an OSM/DEM difference over 25 m, and a missing OSM height keeps its DEM fact without a mismatch. Canyon
rims publish OSM `natural=cliff` segments as `method: "osm-cliff"` features with their OSM `way/N` identity and version;
DEM-derived bank segments use `derived:canyon-rim-<river>-<bank>` with `entityPart` and `method: "dem-canyon-bank"`; a
rim added in the editor has `method: "editor-drawn"` and no `river` or `bank`. A rim may publish one optional integer
`height`; how the build measures it belongs to the data runbook. Its owner-painted `width` belongs to
[ADR 0044](../../docs/decisions/0044-owner-painted-canyon-width.md). Every canyon rim keeps the low side on its right;
an edge without a river is not compared with a centreline
([ADR 0042](../../docs/decisions/0042-one-measured-canyon-rim-height.md)). Every contour runs with higher ground on its
left. Feature length is a fact; build parameters live in provenance. Consumers must keep DEM elevations, height checks
and rim methods separate from OSM facts. It is a structural contract, not a GIS topology proof. Version 5 replaces the
ridge and slope derivation with stored shades in `surface.geojson`, merges contours and summits into `relief.geojson`,
and drops every height-check field as the [version-5 model](#version-5-the-agreed-data-model) states.

Building labels may also include separate `building_number`, building `lamela`, and `entrances` records. Each entrance
retains its OSM node ID, WGS84 coordinates, required inward `bearing`, optional `number`, Ulaz `ref`, `lamela`, and
`street`. Node IDs must be unique across buildings, appear in `address_sources`, and lie on the referenced footprint
boundary. Optional text is nonblank and at most 128 characters; no-number placeholders are rejected as numbers. There
are at most 100 entrances per building. A label needs a legacy house number, a separate building number, or a nonempty
entrance array. Legacy labels remain compatible; when entrances are supplied, consumers use `building_number` for a
separate building number and never promote the legacy aggregate into one. The shared
[fixture](fixtures/building-entrances.json) exercises producer and consumer together. See
[address display and source marking](../../docs/map-data/building-numbers.md).

Entrance `bearing` is clockwise degrees from north in `[0, 360)`. It is the inward normal of the nearest footprint wall
in the Mercator plane, including courtyard edges; ring winding does not change its meaning. The producer computes it and
validation rejects a direction more than 0.1 degrees from that normal. Consumers rotate the local arrow by
`bearing - 180` because its unrotated icon points south, align it with the map, and keep the arrow tip at the entrance.
The shared [orientation cases](fixtures/entrance-orientation-cases.json) are checked by the Python producer and Node
validator; browser tests verify the rotation binding and map/pitch alignment. Because the arrow is displayed, version 5
seeds that bearing as `labelBearing` on the merged entrance feature, so the label file can be retired without losing it;
released versions keep `bearing` inside `building-labels.geojson`. The version-5 rule stores an owner-set angle in
`[0, 360)`; data validates that range but no longer recomputes the wall normal, so the Editor must ask the owner to set
the displayed bearing in the same edit when an entrance moves. The producer's 0.1-degree normal check stays with the
released label file.

## Extracted land and water properties

At released versions, `source-land-water.schema.json` defines the domain properties produced for
`data/sources/land.geojson` and `data/sources/water.geojson`. Identity remains under
[source entities](#source-entity-identity); attribution and geometry stay in the source collections. `kind` is required
and is the published display kind, not a raw OSM tag.

`landKind` covers `country` and preserved Natural Earth `context` outlines, plus extracted `park`, `garden`, `woods`,
`meadow`, `grass`, `scrub`, `sports`, `cemetery` and `playground` areas. `waterKind` covers the derived `ocean`, lake,
river, reservoir, pond, basin and generic `water` areas, the `stream`, `canal`, `ditch` and `drain` lines, and separate
`coastline` lines. Coastlines are features in `water.geojson`, not a ninth source file; the ocean polygon is still
`derived:ocean` and is computed from the reviewed land outline and the OSM coastline.

`osmTag` is the exact lower-case OSM `key=value` that determined the kind; the first rule in the producer's priority
list wins when an object carries several candidate tags. It is required on extracted features and absent only on
preserved outlines and the derived ocean. `name` and `name:en` are verbatim OSM names, copied only when mapped and
nonblank; absent or blank OSM tags produce no property. At released versions `destination: true` is additive and appears
only when a documented green-area destination rule matches; it is never `false`. In version 5 `destination` stays a
boolean the owner sets on the surface object; it is not computed from nearby objects. `tunnel` and `intermittent` carry
verbatim OSM tag values on waterway lines and are absent when unmapped.

`check-data` rejects unsupported kinds, malformed new properties, and clockwise exteriors or counterclockwise holes in
extracted land-cover and water polygons. Preserved country and context outlines keep their source winding. Multipolygon
holes remain part of the geometry; ring order is structural validation, not a GIS topology guarantee. Consumers keep
accepting the older `park`, `water` and `river` values. Version 5 merges these areas and lines into `surface.geojson`;
the stored sea, shades, label lines and shared-edge checks are in the
[version-5 model](#version-5-the-agreed-data-model).

The shared [municipality-area cases](fixtures/municipality-area-cases.json) pin the two kinds in
`municipalities.geojson`: an OSM `municipality` with `ISO3166-2`, and a derived `unassigned-water` area with sorted
`neighbouringMunicipalities`, a `labelPoint`, ordered `edges` and no ISO code. Both adopt source entity identity; water
uses a content-version `entityVersion`. `data/tools/check-data.mjs` and `data/tests/data-validation.test.mjs` validate
both fixtures, and the Python topology check rebuilds their polygons from the same ordered edges.

## Source entity identity

[entity-identity.schema.json](entity-identity.schema.json) defines source identity in `Feature.properties`, separately
from display IDs, attribution strings and snapshot indices. [source-entities.schema.json](source-entities.schema.json)
applies it to every feature in each reviewed source GeoJSON file. Existing geometry and domain contracts still apply;
these schemas add identity without replacing them.

A file adopts version 1 by adding `entitySchemaVersion: 1` to its FeatureCollection. All its features then require
`entityId` and `entityVersion`. `check-data` rejects partial adoption, unknown schema versions, or any of these reserved
identity fields in a file without the marker. Reviewed source collections that carry `entitySchemaVersion: 1` adopt this
identity; an empty adopted collection is valid. The schema describes adopted files; legacy compatibility remains only
for fixtures and explicitly unannotated test data.

| `entityId` prefix               | Meaning                                                                    | `entityVersion`                                         |
| ------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------- |
| `node/N`, `way/N`, `relation/N` | Typed OSM ID: positive decimal, no leading zeros                           | Positive OSM version, or a content hash until recovered |
| `ne:<code>`                     | Natural Earth country code                                                 | Content hash                                            |
| `epodgorica:<stopId>`           | Original stop ID under its source namespace                                | Content hash                                            |
| `derived:<name>`                | Named pipeline output, such as `derived:ocean`                             | Content hash                                            |
| `local:<uuid>`                  | New object with no upstream identity                                       | Content hash                                            |
| `cg-map-id:<uuid>`              | Once-assigned identity for legacy geometry with no reliable upstream match | Content hash                                            |

IDs are strings, including OSM numbers beyond JavaScript's safe integer range. UUIDs use lowercase, hyphenated RFC
variant form, versions 1–8; no nil UUIDs. Codes and stop IDs use ASCII letters, digits, underscores and hyphens; derived
names start with a lowercase letter and use lowercase letters, digits, underscores and hyphens. A version is either a
positive safe integer for OSM, or `sha256:` followed by 64 lowercase hexadecimal digits. Non-OSM objects cannot claim an
OSM version. A content version is an opaque base-revision token, encoded as `sha256:` and a lowercase digest. The
extractor derives it from the preserved static source; the importer derives it from an added feature's reviewed export
bytes. Validation checks its form, not its derivation or the availability of the original base bytes. Split parts share
a token and editor edits retain the base token, so consumers must not try to recompute it from a current feature.

A file whose editor rules allow `add` can adopt version 1: the data-owned importer assigns a fresh `local:<uuid>`
identity and a `sha256:` content version to each addition when it writes an adopted collection. An added feature must
not claim those fields itself. The version hashes the reviewed export as submitted, before the importer adds identity;
later edits keep the assigned base token until a new import replaces the object.

An entity split or clipped into multiple features keeps its ID and version on each part and adds a nonnegative safe
integer `entityPart`, starting at zero. Within a file an ID occurs once without a part, or has distinct part numbers on
all occurrences with the same version. Part numbers need not be contiguous after clipping. A lone numbered part is
valid. `check-data` enforces these collection constraints, which JSON Schema cannot express. The same source entity may
have representations in different files, such as a footprint and an address label; identity does not imply identical
geometry across layers. Merging multiple upstream objects into one entity is forbidden; a genuinely computed object uses
its own `derived:` identity instead.

Identity metadata is preserved by consumer decoding, web normalization and editor edits/exports. It is locked by the
existing editor property rules. It neither replaces the current public place ID, stop ID or footprint-index join, nor
changes version-1 changeset references. Those migrations have their own issues. The shared
[fixture](fixtures/entity-identity-cases.json) covers accepted and rejected metadata and example collections for every
source file; data, web, editor and cross-component tests consume it together.

## Version 2: source entity lineage

Version 2 adds explicit source memberships so every object carries the full list of upstream sources it was built from.
[entity-lineage.schema.json](entity-lineage.schema.json) extends v1 identity with `sourceMemberships` (required, sorted
by `sourceEntityId` then `sourceEntityVersion`, unique by source identity) and optional `entityPart`. An untouched OSM
object lists its own source; a joined object lists several; every part of a split object carries the same memberships; a
new local object has an empty list. `entityVersion` remains the current object version (OSM version while unchanged,
content hash after local edit); original upstream versions live only in `sourceMemberships` and survive local edits.
[source-entities-v2.schema.json](source-entities-v2.schema.json) applies it to every feature in a version-2 collection
(marked by `entitySchemaVersion: 2`). `places-v2.schema.json` and `transit-routes-v2.schema.json` use it for canonical
places, including bus stops, and normalized transit records. `transport-stops-v2.schema.json` remains for Web's existing
stop-view contract; Web migrates separately under [issue #890](https://github.com/ivanov-gv/cg-map/issues/890). The
shared [fixture](fixtures/entity-lineage-cases.json) covers accepted and rejected lineage shapes and example
collections.

## Unreleased changelog (0.4.0)

- The Editor bundle contract no longer accepts unread versions 1 and 2.
- Version-6 Editor bundles and changesets use the canonical 12-file set; bus stops are place edits, and `highway` is
  editable on place and green-area POIs.
- `green-areas.schema.json` and v6 `editor-layers.json` permit a stored `labelLine` on `protected-area` owners as well
  as green kinds; the existing two-or-more-position shape and coordinate bounds remain enforced.

## Pending version 6: source lineage, fact patches and normalized transit

Version 6 is the next `@ivanov-gv/map-contracts` release for `0.4.0`, declared but not emitted here. The producer keeps
writing version 3 and the Editor keeps reading version 5 until their own adoption changes. Version 6 states the revised
model without reinterpreting released versions:

- **Identity and lineage**: `entitySchemaVersion: 2` with `sourceMemberships` on every feature. Joined and split objects
  carry the complete upstream list; local objects have an empty list. Upstream versions never change because of a local
  domain edit.
- **Fact-level patches**: `editor-changeset.schema.json` stays frozen at version 2 for the released bundles. Version 6
  uses `editor-changeset-v3.schema.json`: every object is named by a stable `entityId`/`localId` reference (no snapshot
  `featureIndex`), and a `transit-routes.json` add names its target record array with `reference.recordKind`. Its
  before/after pair expresses fact-level patches. A fact is the geometry or one top-level domain property.
  Identity/version/provenance fields are never facts. Independent objects and independent facts merge; competing local
  values for one fact conflict. An editor value always wins over an upstream change or deletion, emitting a non-blocking
  warning. `editor-merge-report.schema.json` publishes the structured result (`applied`, `conflicts`, `warnings`).
- **Canonical file set**: the version-6 canonical bundle schema contains exactly 12 files: `administrative.geojson`,
  `bridges.geojson`, `buildings.geojson`, `canyon-rims.geojson`, `green-areas.geojson`, `places.geojson`,
  `railways.geojson`, `relief.geojson`, `roads.geojson`, `settlements.geojson`, `surface.geojson` and
  `transit-routes.json`. The canonical registry has a source schema for each entry; `buildings-v2`, `places-v2` and
  `relief-v2` add schemas without replacing their originals. The Editor's version-6 manifest, editing-rule map and
  changeset now use the same file set.
- **Single ownership**: `administrative.geojson` stores country and municipality polygons; country extent is not a land
  mask. `surface.geojson` stores physical `land`, `sea` and water features, with its own required `coverageExtent`
  rectangle `[west, south, east, north]`; no administrative or green-area geometry is borrowed to fill that extent.
  Source coastlines are acquisition input, not a separate canonical object; a legacy `derived:ocean` ID may remain
  opaque while its one physical kind is `sea`. Water kinds use their actual area/line roles, a water-area
  `riverEntityId` optionally links to a river, stream or canal line in the same file. `wikidata` and `wikipedia` are
  waterbody owner facts on genuine water kinds, including reservoirs and river lines; physical background `land` and
  `sea` cannot own them. Surface lakes, ponds, basins, reservoirs and generic water areas may own direct POI roles;
  `river`, `stream`, `canal`, `ditch`, `drain`, land and sea may not. Contact/business facts and `iconPoint` remain
  lake-only; the runtime owner catalog enforces the contact/business facts on both common and part records. Icons are
  optional and never fabricated. `green-areas.geojson` owns parks, other green/protected areas, destination flags,
  position-array `labelLine`s on green and protected-area owners, explicit shades and genuine area POI facts. The area
  owner keeps its direct role and contact/business properties; an icon position is optional and is never fabricated. A
  shade is a `MultiPolygon` with a required `greenAreaEntityId` to one area in that file; it is not part of surface
  geometry and cannot own POI roles.
- **Layer records**: `settlements.geojson` owns settlement points and areas. A `settlement` record may use a sourced
  `Point` or polygon as its one geometry and owns its name/place plus any known population/source facts; unknown values
  stay absent rather than becoming placeholders. A separate `settlement-area` polygon links to a settlement point only
  when one is known and carries no copied settlement facts. No representative point is invented for an area-only
  settlement. `buildings.geojson` v2 owns building polygons, entrance points and separately typed address Points for
  actual OSM address nodes. An address Point keeps its own lineage identity, requires a non-placeholder
  `addr:housenumber`, and may carry the supported `addr:city`, `addr:postcode`, `addr:flats` and `addr:floor` facts. A
  resolved street uses only an explicit `addr:streetEntityId` link; unresolved raw street names stay in
  normalization/provenance reports and block full adoption, not canonical facts. An optional `buildingEntityId` link
  also requires an explicit mapping. Neither link is inferred from text or containment. An address cannot carry
  building, POI or business facts, or copied `labelPoint`/`iconPoint` placements; disused business metadata is never
  promoted to an active role. Data's #678 producer must validate any explicit `buildingEntityId` against an in-file
  `kind: "building"` whose polygon covers the Point; it must not infer the link from containment or introduce a
  cross-file spatial join. Building polygons continue to own their direct facts and `[longitude, latitude]` label/icon
  positions; entrances cannot carry POI or business facts. The nonspatial runtime catalog projects the address kind,
  postal facts and links, while geometry remains in the source file. `roads.geojson` owns road, street, junction and
  geometryless restriction records; a road with a known street relationship links by ID to the geometryless street
  record, which alone owns its names; a road's `ref` remains its separate route-number fact. Unnamed roads need no
  fabricated street object or link. `startNode`/`endNode` are typed graph vertex IDs defined by the road's first/last
  coordinate, not links requiring a separate junction Feature. All endpoints with the same vertex ID must have exactly
  equal positions. Without explicit junction-level metadata, a vertex is ground; optional `junction` Points retain only
  source node metadata such as `level`, `crossing`, `traffic_signals` or `entrance`. Raw `entrance` belongs on a
  `junction` only. For example, `node/10963657727` has `entrance=yes` at `[19.2690573, 42.4318549]` and joins footways
  `way/1180463529` and `way/1180463531`; it is not part of nearby building `way/211159790`, so its point is neither
  reassigned to that building nor snapped to its boundary. No `buildingEntityId` is required. A building-owned entrance
  can still be an implicit road vertex without a duplicate road Feature. The road-span `layer` is distinct from junction
  endpoint level at a bridge/tunnel transition; do not force equality or invent a layer. Restriction `from`, `to` and
  `viaWays` resolve actual road records; `viaNodes` names a real graph vertex, implicit or explicitly represented.
  `relief.geojson` v2 owns contours and summits; only a summit can own POI roles or business facts, while contours own
  elevation and line geometry. `canyon-rims.geojson` owns independent line rims with required `method` (`osm-cliff`,
  `dem-canyon-bank` or `editor-drawn`) and optional `bank`/`riverEntityId`. Bridges keep their reviewed source facts;
  railway ways retain their source `bridge`, `tunnel` and `layer` tags using the same string forms as roads. These
  values stay on the railway owner, with no derived railway level. `places.geojson` v2 owns independent POIs with
  structural `kind: "place"` and at least one direct role fact. A primary `name` is optional, but when supplied must
  contain a non-whitespace character; localized names stay independent and never fill it. Supported `addr:housenumber`,
  `addr:city`, `addr:postcode`, `addr:flats` and `addr:floor` facts remain on their actual POI owner. Optional
  `ref:epodgorica` stores the positive ePodgorica car-park ID that links its live free-spots number to the place. Raw
  street names never enter canonical facts. Unresolved names stay in normalization/provenance reports and block full
  adoption; resolved streets use `addr:streetEntityId`. Data's #678 producer must preserve absent primary names,
  localized names and present postal facts. Acceptance #640 must consume those records without inventing a name. There
  is no cached category or visibility override. A bus stop is a `places.geojson` feature with `kind: "place"`,
  `highway: "bus_stop"`, an `epodgorica:<n>` entity ID and its source membership; normalized `transit-routes.json` v2
  references that place ID. It has flat arrays `lines`, `directions`, `variants`, `timingProfiles`, with one ordered
  stop list per variant and offsets/provenance on timing profiles. Directions own their line link, headsign and source
  identity, not endpoint municipality/classification caches. Each offset corresponds to a served stop occurrence (string
  ID); repeated loop-stop IDs count each time, while genuine shaping points `{turn:[lon,lat]}` are not stops and receive
  no stored offset or interpolation. A variant may also store an optional WGS84 street path from its first stop to its
  last; it is chosen once at import and edited in Editor, never recomputed. There is no `transit-network.json`. The
  source `crossing=informal` value stays verbatim on its junction and distinct from `junctionKind: "crossing"`; it is
  not aliased to `unmarked` or copied to road spans.
- **POI role facts**: [poi-roles.schema.json](poi-roles.schema.json) defines the optional, independent OSM tag values
  `amenity`, `shop`, `tourism`, `historic`, `craft`, `office`, `healthcare`, `man_made`, `leisure` and `highway` as
  nonblank strings of at most 64 characters. The field name maps directly to its source tag key; example values are
  `amenity=cafe`, `shop=convenience`, `tourism=attraction`, `historic=monument`, `craft=tailor`, `office=government`,
  `healthcare=clinic`, `man_made=tower`, `leisure=stadium` and `highway=bus_stop`. Values are raw source strings, not a
  closed cross-key category list. Each value stays on its actual owner and is preserved independently, so one feature
  may keep multiple role facts without choosing a primary category. These fields are not normalized into `poiKind` or
  another cached category. An `iconPoint` is a separately validated optional position and is never required just because
  a role or business fact exists. A stored position may be present even when its owner has no POI role.

## Canonical runtime owner catalog v1

[map-catalog.schema.json](map-catalog.schema.json) defines the projection of canonical owner facts, optional owner point
positions, and normalized transit routes for application consumption. It contains a `version` (fixed at 1), an
`entities` array, and `transitRoutes` with normalized line/direction/variant/timing records.

Each entity record has `entityId`, `owner` (source filename), optional `kind`, `facts`, `links`, optional root-level
`iconPoint`, and optional `parts`. An entity with any source `entityPart`, including a lone part, has `parts` keyed by
that decimal part number so each tile identity resolves; common facts and links remain once at the entity root. A place
has at least one POI role in its effective root-plus-part facts: a shared role is stored at the root, while an unshared
role is present in every part. An `iconPoint` is a WGS84 `[longitude, latitude]` position copied from the owner's stored
`iconPoint`, or—only for a POI-role Point in `places.geojson`—from that Point's own coordinates. A stored `iconPoint`
always wins over a Point geometry. This field is never inferred from polygon or multipolygon geometry, and multipart
owners have one entity-level position rather than per-part positions. Conflicting stored positions block production;
without one, conflicting Point-owner coordinates do too. The schema permits it only for owner files that can supply
stored positions or Point POIs. A role alone does not create a position: an area POI without a stored `iconPoint`
remains unplaced, while an owner without a role may still have a copied stored position.

The catalog intentionally contains no geometry, lineage, or computed defaults—it projects exactly what is stored in the
canonical sources. Entity geometry parts are represented only by their `parts` keys. Normalized transit records retain
an optional `entityPart` when their source record is split, so no record identity is collapsed. Consumers use
`iconPoint` for POI marker placement; the map style places icons at these coordinates.

- **References and patches**: optional entity links use the shared `entity-lineage/v2` ID definition, including OSM,
  Natural Earth, ePodgorica, derived, local and `cg-map-id` namespaces. `addr:streetEntityId` resolves to a `street` in
  `roads.geojson`; `buildingEntityId` resolves to a building; settlement-area, shade and water links retain their
  declared local targets. Version-3 changesets admit exactly the 12 canonical version-6 files and reject
  `transport-stops.geojson`; a stop edit targets its place in `places.geojson`. Version 2 changesets and all released
  bundle/rule versions remain unchanged.
