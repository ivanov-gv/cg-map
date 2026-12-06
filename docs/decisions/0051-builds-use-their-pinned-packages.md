# 0051: Builds use their pinned packages

## Status

Accepted. Supersedes [ADR 0046](0046-editor-builds-take-their-own-core.md).

## Context

This is the owner's 2026-12-06 decision, also recorded in the wiki page "Guidelines - 1. Management": every project
deploys with the versions it pins; a change reaches another project through an explicit version bump; Core-demo previews
map-core and data from main's HEAD. The rule that dev previews dependencies at HEAD stopped fitting when map-core became
canonical-only while Web and Editor remain version 5. Web's ci-publish failed in run 47628800907 because the HEAD core
no longer supplied its expected API.

## Decision

Every Web and Editor build uses the exact map-core, map-data and map-contracts versions pinned in its package.json.
Core-demo remains map-core's dev environment: its workspace core and its data and contracts from the checked-out commit
continue until a map-data release carries canonical data (#682).

## Consequences

Dev pages show what each app pins. A producer change reaches an app's dev page only through a pin bump in that app's own
PR. #646 and #647 bump map-core when Editor and Web migrate.
