# Data ownership

Read [README.md](README.md), [PROVENANCE.md](PROVENANCE.md), and [the data runbook](../docs/runbooks/data.md).

The 13 canonical documents in `sources/` are the only editable map facts. Preserve WGS84 longitude/latitude, ring
closure, attribution, source memberships, and reviewed identities. Contract validation is structural, not a GIS topology
or business-freshness guarantee.

Keep `source-corrections.json`, `green-resolutions.json`, and provenance/licence records. They preserve reviewed
decisions and history; they are not source fallbacks. Do not invent stable IDs for legacy geometry.

Run `make -C data test` for JavaScript tests and `make -C data python-test` for Python tests. Use `make verify PKG=data`
for the complete Data checks.

Geometry changes require `make -C data build-data`; review the rebuilt archive, `release.json`, `map-catalog.json`,
counts, and hashes. The reviewed archive is in `artifacts/`; `dist/web` is temporary assembly output. Data tools must
not import web or backend implementation.
