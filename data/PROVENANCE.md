# Source provenance

The canonical documents in `sources/` are the reviewed map facts. Every feature retains its source membership and
identity; the release records SHA-256 values for all 12 documents.

The original upstream records remain with the sources:

- `provenance.json` is the canonical record of reviewed source snapshots, licences, and retained acquisition facts;
- `car-parks.provenance.json`, `transit-routes.provenance.json`, `transit-network.provenance.json`, and
  `transit-paths.provenance.json` retain source and licence provenance;
- `transport-stops.provenance.json` is the acquisition record for the ePodgorica stops represented as bus-stop places in
  `places.geojson`; it records the upstream snapshot, its own count (719), and its hash;
- `source-corrections.json` and `green-resolutions.json` retain reviewed raw-source decisions for #816.

These records preserve attribution and review history. They do not override, duplicate, or replace a canonical document.
The archived map attributes OpenStreetMap contributors under ODbL; each retained feed sidecar records its own licence
status.

`sources/provenance.json` is the one canonical provenance record used for archive metadata. It records the OSM snapshot,
input URL and PBF SHA-256; Natural Earth and ePodgorica attributions; and Copernicus DEM tile names and hashes,
acquisition URLs, licence, Article 6(a) notice and adapted-product attribution. The shade memberships record Copernicus
lineage while the shade polygons remain locally owned. Archive assembly includes an attribution only when the canonical
documents retain that source's declared membership or owner document.
