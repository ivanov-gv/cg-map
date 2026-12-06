# Cross-project integration

Read [README.md](README.md), [JavaScript](../docs/engineering/javascript.md) and
[readability](../docs/engineering/readability.md).

- This project exists to test the [contracts](../docs/system-architecture/architecture.md#independent-projects) between
  other projects, so it is the one project that may import their code. Add a test here only when it crosses a boundary;
  anything else belongs to the project it tests.
- Read every data source, artifact and tool through [data-root.mjs](data-root.mjs). It uses repository `data/` at HEAD
  by default and honours `MAP_DATA_ROOT`. No other file here may build a repository data path; the repository check
  enforces this.
- Contracts follow the same pattern through [contracts-root.mjs](contracts-root.mjs): HEAD by default, the exact package
  being promoted with `make -C tests verify MAP_CONTRACTS_VERSION=<version>`. No other file here may resolve a
  repository contracts root.
- A normal run tests data at HEAD. A release run tests the exact package being promoted with
  `make -C tests verify MAP_DATA_VERSION=<version>`; the Makefile installs that version and points the integration suite
  at it. The Web artifact always uses Web's own data, contracts and map-core pins.
- Local `make verify PKG=tests` is optional for iterating; the tests pipeline and `CI gate` on GitHub are the merge
  gate.
- Integration tests run Data's producer geometry checks via Python (`data/tools/canonical_geometry.py`); they require
  the interpreter with dependencies from `data/tools/requirements.txt` (notably `shapely`). See the
  [Python dependency for integration tests](README.md#python-dependency-for-integration-tests) section in README.md.
- The Web artifact uses Web's pinned data, contracts and map-core packages. Integration imports outside the built
  artifact use Web's map-core pin through [core-root.mjs](core-root.mjs). Artifact tests may use Web's
  `tests/pinned-contracts.mjs` to compare the artifact with that same pin. Only the map-core import is temporary, until
  the Web Feature migrates Web to the canonical map-core.
