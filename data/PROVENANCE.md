# Source provenance

The canonical documents in `sources/` are the reviewed map facts. Every feature retains its source membership and
identity; the release records SHA-256 values for all 13 documents.

The original upstream records remain with the sources:

- `provenance.json` and `provenance-legacy.json` retain reviewed snapshot and historical metadata;
- `building-labels.provenance.json` retains the building-label acquisition audit;
- `transport-stops.provenance.json`, `transit-routes.provenance.json`, and `transit-network.provenance.json` retain
  ePodgorica feed provenance and licence status;
- `source-corrections.json` and `green-resolutions.json` retain reviewed raw-source decisions for #816.

These records preserve attribution and review history. They do not override, duplicate, or replace a canonical document.
The archived map attributes OpenStreetMap contributors under ODbL; each retained feed sidecar records its own licence
status.
