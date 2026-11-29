# Task: Faster browser tests

Issue: `#57`. The issue and its sub-issues hold scope, status and dependencies; this plan holds their history.

## Context

The full browser suite took over 25 minutes locally and ran as a single CI job, making iteration slow and blocking fast
feedback on PRs. The goal is to bring local runs under 5 minutes with available hardware and have CI select only what a
change needs, without losing the tests that catch real regressions: offline behaviour, updates, and editor exports
through the real importer.

## Decisions

- **CI job time limits** capped at 7 minutes on GitHub, with a 5-minute warning.
  ([ADR 0006](../decisions/0006-ci-time-limits-and-tests-before-merge.md))
- **Split editor browser tests into 6 jobs** to stay under the limit (was one 13-minute job).
- **Web and editor browser jobs use 2 workers** on GitHub runners (no GPU, few CPUs).
- **Local runs opt in to more workers and GPU rendering** via `E2E_WORKERS` and `E2E_ANGLE`.
- **Six fixed waits in web's tests are intentional.** They time input rather than wait for state: the block after a
  camera move, the gap between wheel gestures, and the pace of a drag.
- **`@phone` tag gates phone-layout runs on PRs.** A PR runs phone-layout tests only for specs tagged `@phone`; the
  nightly run covers everything on both layouts.

## History

- 2026-11-08: Editor CI jobs now selected by change (as web's are); `poi-desktop` split into two jobs; fixed waits in
  web replaced with `expectToHold`/`expectCameraToHold` and `mapIdle` (six intentional waits remain); editor update
  takeover diagnosed and fixed; POI-visibility threshold logic moved to map-core unit tests. All three suites with
  `E2E_WORKERS=6 E2E_ANGLE=gl-egl` on a 16-thread machine with an integrated AMD GPU: 5.8 minutes total (web 3.0, editor
  2.5). (#26)
- 2026-11-07: CI job time limits added (ADR 0006); editor suite split into 6 jobs; web and editor browser jobs set to 2
  workers; local GPU rendering enabled where available; `@phone` tag introduced to gate phone-layout runs on PRs;
  browser CI image published. Measured: all three suites, one worker, software rendering: about 25.5 minutes (half
  repeats on phone layout). With `E2E_WORKERS=6 E2E_ANGLE=gl-egl` on the same machine: 6.7 minutes; GPU alone saves
  about 15%, workers do most of the rest. GitHub's standard runners have no GPU and few CPUs. (#20)
- 2026-11-06: Plan created. (#19)
