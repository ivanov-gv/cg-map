# Data contracts and pipeline

## Canonical sources and release

`data/sources/` holds the reviewed canonical map documents: 12 GeoJSON owner files and `transit-routes.json`. They are
validated against Data's pinned `@ivanov-gv/map-contracts` dependency. Provenance and licence records remain beside
them, but they do not provide alternate geometry or facts.

Pending-bundle validation requires the producer's 12 canonical v6 files. As a temporary compatibility shortcut, it also
accepts the legacy `transport-stops.geojson` until Data pins the bus-stop Contracts release (#887); while that file is
present, route stop IDs resolve there. Without it, IDs resolve from `places.geojson` features whose `highway` is
`bus_stop`.

Build the reviewed release after a deliberate canonical source change:

```sh
PATH=$HOME/.cache/cg-map/venv/bin:$PATH make -C data build-data
```

The command validates the canonical documents and atomically replaces `data/artifacts/` with a content-addressed PMTiles
archive, `release.json`, and `map-catalog.json`. Run it twice and compare the archive SHA-256 values before committing.
The build is expensive because it encodes the complete archive.

`make verify PKG=data` runs Data lint, source/release validation, JavaScript tests, and Python checks. The source check
rejects releases marked as fixtures. The pinned Python requirements are in `data/tools/requirements.txt`; use the cache
virtualenv described in [the Data README](../../data/README.md).

## Future imports

Until #816 introduces the replacement import process, canonical documents are the source of reviewed map changes.
`source-corrections.json` and `green-resolutions.json` remain committed reviewed inputs for that work.

## Archive layers

The archive has one canonical owner layer for each geometry-owning document, plus stored `label_points` and
`label_lines`. Canonical documents own their geometry and facts; cross-file validation resolves declared IDs only. See
[the canonical data structure](../map-data/data-structure.md) for owner and validation rules.
