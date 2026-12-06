# 0052: Builds use their pinned packages

## Status

Accepted. Supersedes [ADR 0046](0046-editor-builds-take-their-own-core.md). For Web and Editor dev builds, it also
replaces the app-core rule in [ADR 0005](0005-packages-releases-and-dev-pages.md), the dev-build parts of
[ADR 0020](0020-data-package-pinned-in-app-tests.md), and the dev-and-test-modes outcome note in
[ADR 0021](0021-shared-contracts-as-a-versioned-package.md).

## Context

This is the owner's 2026-12-06 decision, also recorded in the wiki page "Guidelines - 1. Management": every project
deploys with the versions it pins; a change reaches another project through an explicit version bump; Core-demo previews
map-core and data from main's HEAD. It replaces the former Web and Editor dev-build defaults in ADRs 0005, 0020 and
0021: the rule that dev previews dependencies at HEAD stopped fitting when map-core became canonical-only while Web and
Editor remain version 5. Web's ci-publish failed in run 47628800907 because the HEAD core no longer supplied its
expected API.

## Decision

Every Web and Editor build uses the exact map-core, map-data and map-contracts versions pinned in its package.json.
Core-demo remains map-core's dev environment: its workspace core and its data and contracts from the checked-out commit.

## Consequences

Web and Editor dev pages no longer show unreleased data or contracts. A producer change needs a release and a consumer
pin bump before it appears there, and the repository guard permits only Core-demo to name repository contracts. In
return, a producer change cannot break a consumer's dev build. #646 and #647 bump map-core when Editor and Web migrate.
