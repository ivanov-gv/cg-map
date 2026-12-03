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

`data/tools/tile-layers.mjs` is the one definition of the archive's layers. The tile builder selects and filters source
fields with it, writes the same table to `.build/tiles/layer-metadata.json`, and `data/tools/pack.py` copies that
generated table into the archive's `vector_layers` metadata. No second layer list is maintained in Python.

The layers, their source files, zooms and fields are listed once, in the
[archive layers table](../docs/runbooks/data.md#archive-layers).

Low zooms stay light: paths and footways are withheld below zoom 14, minor summits and unnamed settlements appear only
at their detail zooms, and road nodes and entrances are detail-only. Turn restrictions are topological relations, and
transit routes are ordered stop lists with directions; neither is display geometry, so both remain JSON sources rather
than tile layers. Full building tags stay in `buildings.geojson` for the editor; the archive carries only `kind` and
`building:levels`.

Source provenance is described in [PROVENANCE.md](PROVENANCE.md). The data validator uses
[shared contracts](../packages/contracts/README.md), never web implementation.

`check-data` also validates the [source entity contract](../packages/contracts/README.md#source-entity-identity) in the
adopted source GeoJSON files. The extractor writes one feature per line, sorted by entity ID, part and canonical bytes;
extracted OSM coordinates use six decimals. Preserved snapshots keep their published precision and source-specific IDs.
Importer-added features receive a `local:<uuid>` identity and a content version. See the contract for the ID namespaces
and the meaning of a content version.

## Canonical artifact compiler (not adopted by the build)

`tools/canonical-tile-layers.mjs` and `tools/canonical-app-data.mjs` expose the Data-owned projections for the final
12-GeoJSON + 1-JSON model. They accept a caller-supplied `Map` keyed by those canonical filenames; they do not read
`data/sources`, choose a legacy fallback, or change the current archive build. Callers must validate the documents
against the owning contracts first. The shared input check only enforces the closed filename set and document envelope.

`projectCanonicalTileLayers(documents)` returns one `FeatureCollection` per owner layer, plus `label_points`,
`label_lines`, and `icon_points` made only from saved `labelPoint`, `labelLine`, and `iconPoint` values. It keeps owner
geometry intact and uses `entityId` as a property, not as a generated feature index. Road names are joined only through
`streetEntityId`; null graph records remain outside display layers. `compileCanonicalTileLayers(documents, options)`
returns `geojson-vt` indexes for those same layers; clipping, simplification and quantization happen in that index step.

`compileCanonicalAppData(documents)` returns sorted `{entityId, owner, kind?, facts, links}` records and normalized
transit route collections. Split owner parts collapse to one record only when their owner facts and links agree. The
catalog omits editable geometry and lineage provenance; transit keeps route IDs, stop references, turn points and timing
offsets without source lineage or timing provenance. POI roles stay as their source fields on the owner: no `poiKind`,
category, inferred icon point, or reverse stop-to-route list is added.

These APIs are not wired into `tools/build-tiles.mjs` or the published archive. Source adoption and switching defaults
are separate work after the canonical inputs and contracts are ready.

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
schema is missing. Geometry checks run in one Python batch using `PYTHON` or `python3` with the dependencies in
`tools/requirements.txt`. If the default `python3` lacks Shapely, set `PYTHON` to the Data virtualenv interpreter.
Ownership checks stay within their source file, and cross-file references resolve IDs/kinds without spatial joins.
Applying a v3 changeset records reviewed corrections in that bundle's ledger; replay applies those corrections after a
refresh and leaves the ledger unchanged. Changeset timestamps require valid RFC 3339 dates and timezone offsets. On
replay, a missing deletion target is reported as `upstreamObjectMissing`, while a repeated local deletion remains
idempotent; addition collisions report the domain facts actually overridden. Restored split entities inherit source
memberships from surviving parts, and split edits, deletions, and restorations recompute their shared logical version
over surviving parts. Neither command refreshes sources or publishes a release. Focused checks are
`node --test tests/fact-merge.test.mjs tests/pending-bundle.test.mjs` and
`npx --no-install eslint tools tests eslint.config.mjs`, also from `data/`.
