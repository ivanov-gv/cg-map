# Map data

Data owns the reviewed canonical map release. `sources/` contains the 12 GeoJSON owner documents and
`transit-routes.json` described in [the canonical data structure](../docs/map-data/data-structure.md). Those documents
are the only editable map facts.

| Directory    | Purpose                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------- |
| `sources/`   | Canonical documents, reviewed correction ledgers, and preserved source-provenance records |
| `artifacts/` | Reviewed PMTiles archive, `release.json`, and `map-catalog.json`                          |
| `imagery/`   | Bundled satellite sample and its provenance                                               |
| `tools/`     | Canonical validation, assembly, and future PBF normalizers                                |

Run `make -C data build-data` to validate the canonical documents and replace the reviewed archive, release metadata,
and map catalog. Run it twice and compare the archive hashes before committing geography changes. `make verify PKG=data`
runs Data's focused checks.

Data validates its documents with the pinned `@ivanov-gv/map-contracts` package. The package is the consumer boundary;
Data does not read contract schemas from the repository checkout.

Until #816 supplies the next import model, reviewed map changes are made through the canonical documents. The retained
`source-corrections.json` and `green-resolutions.json` are reviewed decisions for that future import; they are not
alternate map sources.

The archive uses canonical owner layers and stored placements only. `map-catalog.json` is compiled from the same
canonical documents. The stage report is disposable and is never committed.

`sources/place-visibility-policy.json` is reviewed POI visibility policy, not map geometry. Canonical app-data output
ships it with the catalog for map-core and Core-demo.
