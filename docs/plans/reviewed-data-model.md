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
