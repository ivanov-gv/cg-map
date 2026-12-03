# Feature #630 phase2: raw PBF staging handoff

## Boundary and API

- `collect_pbf_sources(pbf_path)` makes one pyosmium pass with location and area assembly. It selects the Montenegro
  country, admin-level-6 municipalities, directed coastlines, recognized water areas/lines, supported green areas, and
  named protected areas. Every OSM record has its actual typed source ID, revision, raw tags, and self-membership.
  Missing source geometry and unknown selected water classifications are reported and block candidate creation.
- `read_context_sources(path)` reads identified Natural Earth input. The stage places these context polygons only in
  `administrative.geojson`; it never clips, masks, or contributes to physical surface geometry.
- `build_canonical_candidates(sources, physical_extent, context_sources, shade_sources, source_extent)` returns
  independent administrative, surface, and green-area FeatureCollections. The country polygon may contain water. Surface
  land/sea comes only from directed raw coastlines and its own explicit frame; source water areas/lines keep their
  source identities. Land and sea use explicit `derived:land` / `derived:ocean` IDs, with canonical kinds `land` / `sea`
  and boundary-specific source memberships. Green/protected geometry is not clipped by admin or water. One supported POI
  role can remain on its owning area; multiple incompatible POI roles are refused, not emitted as duplicate identities.
- `stage_candidates(candidates, output_directory, source_report, coverage_extent)` validates all groups before writing
  to a new or empty directory. It refuses destinations overlapping `data/sources`. It writes `administrative.geojson`,
  `surface.geojson`, `green-areas.geojson`, and `acquisition-report.json`; it does not claim or validate the complete
  thirteen document contract.
- Optional `--explicit-shades` input contains real mapped records with geometry, identity, tags, and `owner_id`. No
  shade is inferred from terrain or another canonical file. Raw source tags and Natural Earth properties stay in the
  provenance report; canonical properties use an explicit fact mapping.
- Importer tests create a tiny OSM PBF locally with pyosmium `SimpleWriter`; no test downloads upstream data.

## CLI

```sh
python -m data.tools.osm_extract.canonical_import \
  /path/to/pinned.osm.pbf \
  --output /tmp/canonical-stage \
  --provenance data/sources/provenance.json \
  --context data/sources/context-countries.geojson
```

The PBF bytes must match the reviewed provenance SHA-256. With no `--coverage-bbox`, the physical frame is the pinned
PBF header bounds, recorded as `coverageExtentSource`; `sourceCoverageExtent` is recorded separately and used to clip
admin/green inputs. An explicit `--coverage-bbox WEST SOUTH EAST NORTH` can select another physical rectangle. The
provenance `detail_bbox` is Podgorica city detail, not country coverage, and is not used as a land mask.

## Actual pinned-PBF attempt

- Command:

  ```sh
  /home/ivanov_gv/.cache/cg-map/venv/bin/python \
    -m data.tools.osm_extract.canonical_import \
    /home/ivanov_gv/.cache/cg-map/montenegro-2026-11-21.osm.pbf \
    --output /tmp/junie-session-261203-100317-1fvl/phase2-stage-final \
    --provenance data/sources/provenance.json \
    --context data/sources/context-countries.geojson
  ```

- Input: `/home/ivanov_gv/.cache/cg-map/montenegro-2026-11-21.osm.pbf`.
- Reviewed source: `https://download.geofabrik.de/europe/montenegro/montenegro-latest.osm.pbf`; input date `2026-11-21`;
  snapshot `2026-11-20T21:21:21Z`; SHA-256 `70de54274bad52be8452852995f34280b5cbf37f2bbb207dcf56cb90410a3a5b`.
- Header/physical bounds: west `18.172820`, south `41.616210`, east `20.358827`, north `43.562169`. The PBF hash was
  verified before acquisition.
- Source counts: country `1`, municipality `25`, coastline `263`, water area `1121`, water line `5817`, green area
  `37549`, protected area `31`, context `6`, explicit shade `0`.
- Geometry problems `0`; classification problems `0`. Candidate staging was refused with exit code `2`: `way/383768698`
  version `6` carries both `amenity=fuel` and `shop=convenience` (and `leisure=playground`). The single `poiKind` field
  cannot represent both selected POI roles without a model decision; the source's full raw tags were included in the
  refusal diagnostic. No candidate/report files or reviewed sources were written. Resolve this multi-role mapping with
  the contract owner before retrying adoption.

## Verification

- `/home/ivanov_gv/.cache/cg-map/venv/bin/python -m unittest data.tests.test_canonical_import data.tests.test_canonical_surfaces -v`
  — 36 tests passed.
- `/home/ivanov_gv/.cache/cg-map/venv/bin/python -m py_compile data/tools/osm_extract/canonical_import.py data/tools/osm_extract/canonical_pbf.py data/tools/osm_extract/canonical_surfaces.py data/tests/test_canonical_import.py data/tests/test_canonical_surfaces.py`
  — passed.
- `awk 'length($0) > 88 { print FNR ":" length($0) ":" $0; has_long_lines=1 } END { exit has_long_lines }' data/tools/osm_extract/canonical_import.py data/tools/osm_extract/canonical_pbf.py data/tools/osm_extract/canonical_surfaces.py data/tests/test_canonical_import.py data/tests/test_canonical_surfaces.py`
  — passed with no overlong lines.
- `npm run lint:md` passed with zero Markdown lint issues and all checked files formatted. Forced Prettier check for the
  two ignored `.build` handoffs also passed.
- Scratch-only mutation that added raw `source:note` to the canonical tag map failed
  `test_grouping_is_independent_and_emits_sea_not_coastline` on its administrative property assertion. The scratch copy
  was under `/tmp`.

## Limitations

- This is a stage-only acquisition boundary for the first three canonical documents. It is not complete thirteen-file
  import/adoption, does not migrate reviewed snapshots, and does not run sibling Contracts/Data validation.
- The real PBF cannot yet produce a complete candidate stage until the multi-role source mapping is resolved. No
  upstream data was refreshed.
