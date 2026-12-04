# Task: Reviewed data model

Issue: #639. The issue and its sub-issues hold scope, status and dependencies; this plan holds their history.

## Context

The owner-updated Wiki ([Data - 1.Layers](https://github.com/ivanov-gv/cg-map/wiki/Data---1.Layers), revision `1dc3025`)
clarified the target data model. This plan records the documentation alignment work for Features #637, #638, #639, and
acceptance project #640; it is history only, not a status tracker.

## Decisions

- Preserve accepted ADRs as historical records and add concise outcome notes instead of rewriting original decisions.
- Align repository guidance with the owner Wiki without claiming that current code or data already implement the pending
  model.

## History

- 2026-12-02: Aligned root and data guidance, runbook wording, and data-model ADR outcome notes with the owner Wiki
  revision `1dc3025`. Recorded the clarification that administrative areas are polygons, municipality polygons may leave
  reviewed unassigned water, unassigned water is not sea by default, upstream source lineage may be many-to-many, facts
  are not duplicated across objects or files, transit uses canonical stops and ID-only route/pattern references, stop
  side is not a required model fact, and patches merge at fact granularity with Editor-priority external refresh
  warnings. (#639, Features #637 #638 #639, acceptance #640)
- 2026-12-03: Created authoritative `docs/map-data/data-structure.md` documenting the canonical 13-file structure (12
  GeoJSON + 1 JSON) with per-file ownership, local checks, cross-file ID resolution rules, and key architectural
  principles (single-fact ownership, geometry vs ID vs graph/domain checks, valid municipality gaps, administrative vs
  physical land independence, green/water independence, canyon without river, lineage/provenance, placements vs computed
  caches, upstream acquisition vs tile-build derivatives, migration/release boundaries, retired files, caches). Updated
  `docs/map-data/README.md` to link the new document. Reference names aligned with Contracts: `addr:streetEntityId` →
  kind `street`, `buildingEntityId` for POI host link, `riverEntityId` for optional rim link. No `hostEntityId`,
  `waterbodyEntityId`, or `summits` file invented. (#639)
- 2026-12-03: Lead cross-check corrected the target page's height-check ownership, shade-owner field name, optional
  river-link semantics, legacy derivation guidance, and current-versus-target release status. Legacy tools are now
  explicitly context only; the target is not presented as implemented or assigned an unsupported bundle/schema version
  or publication. (#639)
- 2026-12-04: Owner decisions recorded for settlement-scoped street identity and explicit reviewed ledger corrections
  (links: [data-structure.md#street-identity](../map-data/data-structure.md#street-identity),
  [#lineage-and-provenance](../map-data/data-structure.md#lineage-and-provenance)). (#699, #696, #637)
- 2026-12-04: Owner decision: Data finishes adoption-ready; the source swap is deferred to the consumer-migration phase.
  Candidate reproducible from committed inputs, reviewed archive buildable through an explicit command, v5 stays the
  default. (#730, #682)
