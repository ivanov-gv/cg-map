# Building addresses and entrances

`data/sources/buildings.geojson` owns building polygons and their address facts. It also stores `kind: address` and
`kind: entrance` point features in the same document. Each feature keeps its entity identity, version, and source
memberships. Address and entrance points link to their footprint with `buildingEntityId`; `addr:streetEntityId` refers
to a `kind: street` in `roads.geojson`.

`addr:housenumber`, `addr:city`, `addr:postcode`, `addr:floor`, `addr:flats`, `entrance`, and `ref` remain source values
on the owning building, address, or entrance feature. `nohousenumber: "yes"` records an explicit no-number value.
Unrecorded numbers remain absent: the canonical documents do not infer a nearby footprint, interpolate numbers, or
create numeric ranges. `labelPoint` and `iconPoint` are stored placements; geometry validation checks their ownership
rather than recalculating them during the archive build.

Map-core owns the display threshold for these stored numbers; see its
[cartography rules](../../packages/map-core/README.md#cartography).

`make -C data build-data` validates the 13 canonical documents and rebuilds the archive and catalog; it does not import
a PBF or generate building labels. The planned #816 importer will refresh from the pinned PBF using the canonical
documents as its starting state. It must preserve reviewed corrections only on exact source ID, version, and raw-value
matches and must not invent missing address facts.
