# 0051: Derived street identity and whole-object links

## Status

Accepted.

## Context

Task #515 seeds version-5 `roads.geojson` from today's road sources. A street is computed from a connected group of
same-named ways, so the group's lowest way ID is already a road identity in the same file. Treating that road ID as the
street identity merged upstream objects into one entity and forced the seeder to omit 1,378 computed streets as
collisions. Separately, an early assumption that the Editor resolves a repeated `entityId` to its last feature kept some
roads whole for turn rules and made file order part of the data model. Both workarounds satisfied a narrow reading of a
rule but broke its intent: a computed object needs its own identity, and a link must not depend on which part was
written last.

## Decision

A seeded street is a computed version-5 object with `entityId`
`derived:street-<lowest way number in its connected same-named group>` and a `sha256:` content version. Roads link to it
with `streetEntityId`; later address tasks use `addr:streetEntityId`. The released version 1–4 lowest-way-ID address
join stays historical and does not define this identity.

A link names one `entityId` and selects every feature carrying it. A turn rule holds when some part of a split road ends
at its via junction, and when via-way parts form one chain. Every road with a stated interior node is split, including
roads named at both ends and roads used as via ways. No part is privileged by its position in the file, and the seeder's
validation resolves links to all parts. The Editor receives the same change in Task #589.

## Consequences

The pending version-5 link patterns admit `derived:` targets, while released contract versions stay frozen. Street
groups no longer disappear from the seed and there is no collision report. Split roads can serve every turn rule, so the
26 nodes previously held for turn rules convert; the four nodes with no road vertex and one with conflicting levels
remain reported until the source owner answers #515. Consumers must resolve a repeated identity to the whole object
rather than one feature. The identity and version rules stay in
[Version 5 identity](../../packages/contracts/README.md#version-5-identity); the seed procedure stays in the
[data runbook](../runbooks/data.md#one-time-version-5-seeders).

## Outcome note (2026-11-29)

The apparent constraint was that one `entityId` could resolve to only the last written feature, and that a computed
street could not take the group's lowest way ID because that ID was already a road. The identity rule's intent is to
name one object without merging upstream objects, not to forbid a separate computed object. The experiment copied the
pre-change seeder into `.build/scratch/task515-before` and ran the new derived-street case against that copy:

```sh
node .build/scratch/task515-before/proof.mjs
```

It failed as expected:

```text
Before the change: 0 street objects
AssertionError [ERR_ASSERTION]: a computed street should take a derived identity

0 !== 1
```

The old seeder omitted the street rather than proving a format limit. The scope is limited to computed streets in the
version-5 seed and to links inside `roads.geojson`; released versions and other identity rules stay unchanged.
