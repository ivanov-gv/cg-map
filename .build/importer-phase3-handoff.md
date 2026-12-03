# Feature #630 phase3: canonical entity normalization handoff

## Boundary and APIs

- Added `data.tools.osm_extract.canonical_entities`. It reads only the existing reviewed source IDs plus the pinned PBF
  records for those IDs; it does not refresh, replace, or edit `data/sources`.
- `collect_reviewed_pbf_inventory(pbf_path, inventory, geometry_ids)` returns exact typed OSM IDs, versions, raw tags,
  and only requested source geometry. Closed POI areas retain their original Polygon/MultiPolygon, never the legacy
  representative Point. The two road-audit ways are a separate audit-only inventory, not map coverage.
- `normalize_buildings`, `normalize_settlements`, and `normalize_places` are pure candidate normalizers. They preserve
  source memberships and stored placements, transfer only through explicit entity IDs, keep unknown/retired values in
  the report, and refuse ambiguous identities or fact/geometry conflicts.
- `normalize_reviewed_entities(sources, raw_entities)` composes the three owner documents and the keyed
  `ownerFactTransfers`, `settlementAreaFactTransfers`, `resolvedOwnerCollisions`, and `roadNodeFactTransfers` reports.
  `write_entity_candidates(candidates, report, output_directory)` accepts only a new/empty directory under `/tmp` and
  refuses any remaining conflicts.
- Source roles remain independent scalar properties: `amenity`, `shop`, `tourism`, `historic`, `craft`, `office`,
  `leisure`, `healthcare`, and `man_made`. Green `leisure` already represented by the structural kind is not duplicated;
  a building with both `building=yes` and a genuine leisure role retains both facts.
- `labelPoint` comes from `building-labels.geojson` geometry and is documented in the report as a reviewed placement
  annotation, not an upstream OSM point. `iconPoint` is preserved as a reviewed annotation from the building source.
- CLI:

  ```sh
  /home/ivanov_gv/.cache/cg-map/venv/bin/python \
    -m data.tools.osm_extract.canonical_entities \
    /home/ivanov_gv/.cache/cg-map/montenegro-2026-11-21.osm.pbf \
    --sources data/sources \
    --provenance data/sources/provenance.json \
    --output /tmp/junie-session-261203-100317-1fvl/phase3-owner-stage-commit
  ```

## Pinned-PBF attempt

- PBF: `/home/ivanov_gv/.cache/cg-map/montenegro-2026-11-21.osm.pbf`; 34,780,415 bytes; SHA-256
  `70de54274bad52be8452852995f34280b5cbf37f2bbb207dcf56cb90410a3a5b`.
- Reviewed replication snapshot `2026-11-20T21:21:21Z`, sequence `4962`, source URL
  `https://download.geofabrik.de/europe/montenegro/montenegro-latest.osm.pbf`. Filename, checksum, and replication
  timestamp all match `data/sources/provenance.json`; PBF contains no multiple object versions.
- Exact reviewed inventory: `50,261/50,261` OSM IDs acquired; missing IDs `0`. Groups: buildings `44,135`, places
  `1,977`, settlements `4,266`.
- Candidate outputs (staged only, not adopted):
  - `/tmp/junie-session-261203-100317-1fvl/phase3-owner-stage-commit/buildings.geojson` — 43,978 building owners and 156
    standalone entrance features.
  - `/tmp/junie-session-261203-100317-1fvl/phase3-owner-stage-commit/settlements.geojson` — 4,009 points and 257 areas,
    including all 15 unlinked area-only settlements.
  - `/tmp/junie-session-261203-100317-1fvl/phase3-owner-stage-commit/places.geojson` — 1,851 independent source places.
  - Full acquisition/retirement/conflict report:
    `/tmp/junie-session-261203-100317-1fvl/phase3-owner-stage-commit/entity-normalization-report.json` (1,659,168
    bytes).
- The six exact building/land overlaps resolve to one building owner, preserving `leisure` as a distinct role alongside
  other roles. The duplicate green IDs are listed in `excludedGreenOwnerIds`: `way/28139599`, `way/28160061`,
  `way/28666010`, `way/383768698`, `way/570769018`, `way/727888224`. The multi-role `way/383768698` has no duplicate
  place feature; its amenity/shop/leisure facts are on the building owner.
- The road-node exception is not emitted as a building entrance. Task 650 receives node `node/10963657727`, version 1,
  its original Point `[19.2690573, 42.4318549]`, `entrance=yes`, self-membership, and a `kind=junction` owner proposal.
  Its false parent `way/211159790` is retired. Pinned PBF verification confirms footway memberships `way/1180463529` v3
  (`tunnel=building_passage`) and `way/1180463531` v2 both contain the node. The other 156 explicit building entrance
  associations remain at their original coordinates.
- The 126 same-object POI transfers are keyed by identity: 117 to buildings, 1 to green areas, 3 to water surfaces, and
  5 to relief/summit owners. Other target domains are represented only in the transfer report, not as extra map files.
- No normalization conflicts or missing identities remain. Linked settlement areas transfer only facts absent on the
  explicitly linked point; none were absent in this snapshot. The report retains 280 area facts whose target point
  already owns the field (242 `name`, 8 `name:en`, 28 `place`, 2 `population`); values were not compared.

## Retired and unmapped source facts

- The report records 10,549 exact unmapped source facts, including values from legacy files and pinned-PBF tags not
  represented in the v6 owner vocabulary. Examples: settlement `wikidata` 748, `capital` 21, `admin_level` 6,
  `building_number` 42, POI/label street strings, and raw tags such as `addr:city`, `atm`, `operator`, and name
  variants. They remain in `unmappedSourceFacts`, not in a raw-tag property bag.
- Legacy caches/aliases are counted in `retiredFieldCounts`: building `osm_id` 43,978; label `osm_id` and
  `footprintIndex` 1,207 each, `address_sources` 1,207, and 83 nested entrance arrays; settlement `municipality` and
  `rank` 4,009 each; places `id`, `category`, `visibilityLevel`, and provenance `source` 1,977 each, `standalone` 728,
  and `buildingEntityId` 1,090 (all inferred by containment). The entrance file retires exactly one false
  `buildingEntityId`; 156 valid entrance-to-building IDs remain.
- `addr:streetEntityId(s)` values were generated by legacy name matching and are retired; copied/free-text street names
  and unsupported address facts remain auditable in the report. No new street IDs or placements were inferred.

## Next orchestrator integration and limits

- Merge the three staged documents with the other owner documents only in the final orchestrator. Apply
  `ownerFactTransfers` by `(targetCollection, entityId)`; honor all six `resolvedOwnerCollisions` and omit the listed
  green duplicates. Transfer the Task 650 road-node proposal to the road-node owner; do not restore the false building
  parent. Preserve the explicit settlement-area links and review `untransferredAreaFacts` without name/geometry
  matching.
- Run the final Contracts/Data validators there. This phase deliberately does not duplicate schema or topology
  validation and does not claim complete thirteen-file adoption. Candidate docs and report are temporary `/tmp` outputs;
  reviewed snapshots and released contracts are unchanged.
- The complete unmapped-value list and conflict details are in the acquisition report above. No unresolved identity,
  geometry, or role ambiguity was found in the pinned snapshot.

## Verification

- `/home/ivanov_gv/.cache/cg-map/venv/bin/python -m unittest data.tests.test_canonical_entities data.tests.test_canonical_import data.tests.test_canonical_surfaces -v`
  — 46 tests passed.
- `python -m py_compile` for the new module and test; `git diff --check`; 88-character line check; AST function-length
  check (60 lines maximum) — passed.
- Read-only pinned-PBF CLI above — exit 0; all reviewed IDs acquired; staged the three documents and report.
- Behavioral scratch proof ran `git archive HEAD data/tools/osm_extract` under `/tmp`, then exercised the archived
  `PlacesLayer.way` on a tiny closed area POI. Its Polygon assertion failed with
  `expected original Polygon; legacy PlacesLayer emitted Point`. The new tiny-PBF regression confirms the collector
  preserves source Polygon/MultiPolygon geometry, including the audited road-node/way membership versions.
