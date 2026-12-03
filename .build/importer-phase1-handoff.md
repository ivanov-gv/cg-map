# Feature #630: raw acquisition helper handoff

## API

- `acquire_administrative(country_sources, municipality_sources, coverage_extent)` clips raw country and municipality
  polygons independently. Municipalities outside coverage are omitted; an in-extent municipality requires
  `ISO3166-2`.
- `acquire_physical_surface(coastline_sources, water_area_sources, water_line_sources, coverage_extent,
  derived_identities)` uses directed raw coastlines and the explicit extent to partition land/ocean. The identity map
  requires caller-provided `land`/`ocean` identities for each nonempty derived polygon.
- `acquire_green_areas(green_area_sources, protected_area_sources, shade_sources, coverage_extent)` keeps green,
  protected, and explicit shade geometry independent from water/admin. Each shade requires an `owner_id` resolving to an
  emitted green/protected feature.
- Source records contain GeoJSON geometry, `identity` (`entityId`, `entityVersion`), and raw `tags`; extents and
  geometries are validated as WGS84. Candidate features retain nonempty source tags, explicit identities, stable ordering,
  and six-decimal coordinates.

## Implemented cases

- Reject malformed/missing identities, tags, geometry, invalid coverage, unsupported source kinds, and physical coverage
  that raw directed coastlines cannot partition; do not fabricate land, ocean, municipality, or shade geometry.
- Keep administrative polygons independent of physical surfaces, subtract raw water areas from derived land/ocean, and
  preserve raw coastline/water source features and their properties.
- Leave green geometry unchanged by water/admin boundaries and validate shade ownership within the emitted green-area
  document. No schema construction, cross-file geometry checks, or persisted membership/copy caches were added.

## Verification

- `/home/ivanov_gv/.cache/cg-map/venv/bin/python -m unittest data.tests.test_canonical_surfaces -v` — 25 tests passed.
- `/home/ivanov_gv/.cache/cg-map/venv/bin/python -m py_compile data/tools/osm_extract/canonical_surfaces.py data/tests/test_canonical_surfaces.py` — passed.
- A scratch-copy mutation changed coastline side classification; the direction test failed at
  `forward_land.covers(north_point_geometry)` (`AssertionError: False is not true`).
- A scratch-copy mutation injected `derived:fake-green`; the identity test failed because the emitted ID set contained
  that unexpected ID. This exact-ID assertion covers the removed count-only green gap test. Both proofs ran from `/tmp`
  copies and did not modify the worktree.

## Limitations

- This is a raw-input helper only: it is not wired into the OSM extraction CLI, source acquisition, or the thirteen-file
  importer/adoption flow.
- No data rebuild or real-snapshot validation was run; this phase used only tiny in-memory fixtures as specified.