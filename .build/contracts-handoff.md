# Feature #637 contracts handoff

Corrective contract work is limited to `packages/contracts`. These version-6 formats are declared for the next exact
package release; producers and consumers have not adopted them here. No backend API, pipeline, source data or geography
was changed or regenerated.

## Bundle registration

`editor-bundle.schema.json` registers version 6 with exactly these 13 names; `editor-layers.json` registers a matching
`bundleRules["6"].layers` entry for each:

1. `administrative.geojson`
2. `bridges.geojson`
3. `buildings.geojson`
4. `canyon-rims.geojson`
5. `green-areas.geojson`
6. `places.geojson`
7. `railways.geojson`
8. `relief.geojson`
9. `roads.geojson`
10. `settlements.geojson`
11. `surface.geojson`
12. `transit-routes.json`
13. `transport-stops.geojson`

The source schema mapping is:

| Bundle file | Schema file | Schema ID | Shape and owner |
| --- | --- | --- | --- |
| `administrative.geojson` | `administrative.schema.json` | `https://github.com/ivanov-gv/cg-map/contracts/administrative/v1` | Lineaged country and municipality polygons; country extent is not a land mask. |
| `bridges.geojson` | `bridges.schema.json` | `https://github.com/ivanov-gv/cg-map/contracts/bridges/v1` | Lineaged bridge-deck polygons; source road IDs remain provenance, not links. |
| `buildings.geojson` | `buildings-v2.schema.json` | `https://github.com/ivanov-gv/cg-map/contracts/buildings/v2` | Building polygons and entrance points, address/business facts, direct label/icon positions. |
| `canyon-rims.geojson` | `canyon-rims.schema.json` | `https://github.com/ivanov-gv/cg-map/contracts/canyon-rims/v1` | Independent line rims; `method` is required, bank and river link are optional. |
| `green-areas.geojson` | `green-areas.schema.json` | `https://github.com/ivanov-gv/cg-map/contracts/green-areas/v1` | Green/protected areas and separate shade multipolygons. |
| `places.geojson` | `places-v2.schema.json` | `https://github.com/ivanov-gv/cg-map/contracts/places/v2` | Independent point POIs with owner-set optional building/street links. |
| `railways.geojson` | `railways.schema.json` | `https://github.com/ivanov-gv/cg-map/contracts/railways/v1` | Line, point or polygon railway records with their mapped facts. |
| `relief.geojson` | `relief-v2.schema.json` | `https://github.com/ivanov-gv/cg-map/contracts/relief/v2` | Contour lines and summit points; no cached comparison or retired ridge/slope/rim data. |
| `roads.geojson` | `roads.schema.json` | `https://github.com/ivanov-gv/cg-map/contracts/roads/v1` | Road lines, no-geometry streets, junction/restriction points and their explicit links. |
| `settlements.geojson` | `settlements.schema.json` | `https://github.com/ivanov-gv/cg-map/contracts/settlements/v1` | Settlement points and optional areas linked back to their point. |
| `surface.geojson` | `surface.schema.json` | `https://github.com/ivanov-gv/cg-map/contracts/surface/v1` | Physical land and water features with their own required coverage rectangle. |
| `transit-routes.json` | `transit-routes-v2.schema.json` | `https://github.com/ivanov-gv/cg-map/contracts/transit-routes/v2` | Normalized `lines`, `directions`, `variants` and `timingProfiles` arrays. |
| `transport-stops.geojson` | `transport-stops-v2.schema.json` | `https://github.com/ivanov-gv/cg-map/contracts/transport-stops/v2` | Canonical point stops owning position and optional published names. |

The new buildings, places and relief v2 schemas do not replace `buildings.schema.json`, `places.schema.json` or
`relief.schema.json`. The bundle-v6 manifest, rules and schema mapping are checked together by contracts tests. The
released top-level rules and bundle versions 1–5 remain frozen.

## Ownership and geometry

- `administrative.geojson` requires lineage on each feature. Countries and municipalities are separate kinds. Countries
  require a name but may omit an ISO code; country codes such as `AL` are valid without a municipality suffix.
  Municipalities require a name, `ME-XX` code and direct WGS84 `labelPoint`. Gaps are not represented as `sea`.
- `surface.geojson` requires a root `coverageExtent` tuple `[west, south, east, north]`. It stores physical `land`,
  `ocean`, coastline and water features only. Land/ocean/water areas use polygon geometry; coastline, ditch and drain use
  lines; river, canal and stream can use their mapped area or line role. It has no administrative or green geometry
  dependency and no green/admin-owned properties. Waterbody POI facts stay on the waterbody; `poiKind` requires a direct
  `iconPoint` on a lake. A water-area `riverEntityId` is optional and resolves to a river/stream/canal line in this file.
- `green-areas.geojson` owns parks, gardens, woods, meadows, grass, scrub, sports, cemeteries, playgrounds,
  protected areas and shades. `destination` and `labelLine` are green-area facts; `labelLine` is an ordered array of
  WGS84 `[longitude, latitude]` positions. A shade is a `MultiPolygon` with a required `greenAreaEntityId` to one
  non-shade area in the same file. It is not a surface feature. Shade cardinality and containment are local data checks.
- `canyon-rims.geojson` requires kind `canyon-rim` and one of `osm-cliff`, `dem-canyon-bank` or `editor-drawn` as
  `method`. `bank`, height, width and `riverEntityId` are optional; no method implies a river or bank and no inferred
  orientation is stored.
- Point/label/icon positions in the affected schemas are direct two-number `[longitude, latitude]` tuples. They are not
  GeoJSON Point wrappers; `labelLine` is an array of those tuples. Building, summit and waterbody POI facts stay on
  their owning objects; `places.geojson` holds independent POIs.
- All GeoJSON source collections declare `entitySchemaVersion: 2` and require `entityId`, `entityVersion` and
  `sourceMemberships`. Collection and Feature envelopes reject unknown fields, and property allowlists reject aliases,
  caches and uncontracted fields. Transit routes use the separate normalized JSON document schema.

## Shared identities and references

Optional entity-ID fields in source schemas reference
`https://github.com/ivanov-gv/cg-map/contracts/entity-lineage/v2#/$defs/entityId`. The definition covers typed OSM IDs,
Natural Earth, ePodgorica, derived, local UUID and legacy `cg-map-id` namespaces. Version-6 editing rules use the same
namespace union for their ID patterns.

- `addr:streetEntityId` resolves to kind `street` in `roads.geojson`.
- `buildingEntityId` resolves to a building polygon in `buildings.geojson`.
- `settlementEntityId` resolves to a settlement point in `settlements.geojson`.
- `greenAreaEntityId` resolves to a non-shade area in `green-areas.geojson`.
- `surface.geojson` water-area `riverEntityId` resolves to a same-file river, stream or canal line. A rim's
  `riverEntityId` remains optional and does not create a required topology/orientation check.
- Transit stop references use the same shared entity-ID definition. `bridges.sourceRoadIds` remains source provenance,
  not a target link.

`editor-changeset-v3.schema.json` (`https://github.com/ivanov-gv/cg-map/contracts/editor-changeset/v3`) restricts
operation filenames, base-map keys and field-item target filenames to the same 13-name allowlist. Changeset v2 remains
unchanged.

## Verification

`make verify PKG=packages/contracts` passes the package ESLint and all 50 contract tests. The tests cover exact bundle
selection/file-set alignment, populated lineage records, strict aliases/unknown fields, source ownership and geometry,
shared ID namespaces and target kinds, positional shapes, all canyon methods, country codes, and changeset-v3 filename
acceptance. No producer or consumer project was run or changed.