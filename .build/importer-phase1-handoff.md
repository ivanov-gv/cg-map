# Feature #630: raw acquisition helper handoff

## API

- `acquire_administrative(country_sources, municipality_sources, coverage_extent)` clips raw country and municipality
  polygons independently. Municipalities outside coverage are omitted; an in-extent municipality requires `ISO3166-2`.
- `acquire_physical_surface(coastline_sources, water_area_sources, water_line_sources, coverage_extent, derived_identities)`
  uses directed raw coastlines and the explicit extent to partition land/sea. The identity map requires caller-provided
  `land`/`ocean` identities for each nonempty derived polygon; `ocean` is emitted as kind `sea`.
- `acquire_green_areas(green_area_sources, protected_area_sources, shade_sources, coverage_extent)` keeps green,
  protected, and explicit shade geometry independent from water/admin. Each shade requires an `owner_id` resolving to an
  emitted green/protected feature.
- Source records contain GeoJSON geometry, `identity` (`entityId`, `entityVersion`), and raw `tags`; extents and
  geometries are validated as WGS84. Candidate features retain nonempty source tags, explicit identities, stable
  ordering, and six-decimal coordinates.

## Implemented cases

- Reject malformed/missing identities, tags, geometry, invalid coverage, unsupported source kinds, and physical coverage
  that raw directed coastlines cannot partition; do not fabricate land, sea, municipality, or shade geometry.
- Keep administrative polygons independent of physical surfaces, subtract raw water areas from derived land/sea, and use
  coastlines as partition inputs only; source water-area and water-line features retain their identities and tags.
- Leave green geometry unchanged by water/admin boundaries and validate shade ownership within the emitted green-area
  document. No schema construction, cross-file geometry checks, or persisted membership/copy caches were added.

## Verification

- `/home/ivanov_gv/.cache/cg-map/venv/bin/python -m unittest data.tests.test_canonical_surfaces -v` — 25 tests passed.
- `/home/ivanov_gv/.cache/cg-map/venv/bin/python -m py_compile data/tools/osm_extract/canonical_surfaces.py data/tests/test_canonical_surfaces.py`
  — passed.
- A scratch-copy mutation changed coastline side classification; the direction test failed at
  `forward_land.covers(north_point_geometry)` (`AssertionError: False is not true`).
- A scratch-copy mutation injected `derived:fake-green`; the identity test failed because the emitted ID set contained
  that unexpected ID. This exact-ID assertion covers the removed count-only green gap test. Both proofs ran from `/tmp`
  copies and did not modify the worktree.

## Limitations

- Phase1 supplied the pure raw-input helper. Phase2 adds a stage-only pinned-PBF CLI, but does not complete the
  thirteen-file importer or source adoption; see `.build/importer-phase2-handoff.md`.
- No reviewed source was rebuilt or adopted. The phase2 real-PBF stage is blocked by a multi-role source ambiguity,
  documented with counts and raw tags in the phase2 handoff.
