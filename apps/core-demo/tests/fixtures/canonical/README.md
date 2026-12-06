# Canonical demo fixture

Synthetic test data only; never use this archive as a reviewed release. The archive and catalog are generated together
from Data's `data/tests/fixtures/canonical-archive` bundle by the #728 fixture builder. From the repository root, with
Data's Python environment available, regenerate once into an empty temporary directory:

```sh
OUTPUT="$(mktemp -d /tmp/cg-map-demo-fixture-XXXXXX)"
PATH="$HOME/.cache/cg-map/venv/bin:$PATH" make -C data build-fixture-archive \
  BUNDLE=tests/fixtures/canonical-archive OUTPUT="$OUTPUT"
```

Copy the generated `release.json`, `map-catalog.json` and content-addressed archive together into this directory. The
bundle path is relative to `data/` because make runs there. The fixture builder arrives on this branch with #728.
Visibility thresholds and policy come from the app's selected contracts and data roots, not from the synthetic catalog.
