# 0053: Core-demo builds use pinned packages

## Status

Accepted. Supersedes Core-demo guidance in [ADR 0005](0005-packages-releases-and-dev-pages.md),
[ADR 0046](0046-editor-builds-take-their-own-core.md) and [ADR 0052](0052-builds-use-their-pinned-packages.md).

## Context

The owner approved a canonical Core-demo preview as the product: the plain build and the dev Pages site must show the
same reviewed artifact. The previous build used repository core, data and contracts, with a synthetic archive fixture
for ordinary builds. A producer change could therefore alter the dev site without a package release or pin update.

## Decision

Core-demo builds default to the exact map-core, map-data and map-contracts versions pinned in its `package.json`. A
local `MAP_*_ROOT` override may select a staged package for comparison; `dev`, CI and Pages use the manifest pins. The
plain build is the approval preview. To review unreleased work, publish a `0.0.0-dev.<commit>` package and pin it rather
than reading another project's repository folder.

## Consequences

A producer change reaches the approved dev site only after its package is released and this app updates its pin. The
approved site cannot drift with repository HEAD, and its browser journeys use real entities from the pinned data
catalog. An unreleased preview needs a published dev package and an explicit pin change.
