# Task: Editor offline tests

Issue: `#578`, part of `#455`. The issue and its sub-issues hold scope, status and dependencies; this plan holds their
history.

## Context

The issue's "17 cases / 268 s CI" was an earlier count: at this branch point the offline suite declared 15 whole-app
cases (30 project results), and its measured local baseline was 364.67 s wall. It proved install, update and
multi-window behavior. Six cases repeated startup to check work that either duplicated another case or could be checked
beside the code it exercises. This step removes the duplication without weakening service-worker, update or multi-window
coverage, and measures the result on the same machine with the same worker count.

## Decisions

- Service-worker install, release replacement, failed/tampered installs and multi-window hand-off stay whole-app. Only
  duplicate update cases are merged, and pure version/cache logic moves to unit tests beside `src/offline/*.js`.
- The merged release case keeps both update phases: a click replaces the page without downloading an unchanged map, then
  a new map replaces its caches and works after the server stops. It still asserts the `#error` element is hidden.
- The merged blocked-update case keeps both `app.js` wiring paths: `editing.hasUnappliedEdit` for an open edit and
  `drafts.hasOnlyInMemoryChanges()` for a draft that could not be saved. The merged refusal case keeps both worker
  checks: shell-byte verification and archive verification.
- `cacheNamesOf` and `obsoleteCacheNamesOf` move from `src/sw.js` to `src/offline/offline-cache.js`, shared by the
  worker and new direct tests. Byte-range, quiet-window and release-manifest tests move out of `tests/offline.test.mjs`
  into `src/offline/offline-cache.test.js`, `src/offline/update-quiet.test.js` and `tools/offline-manifest.test.js`.
- Repeated harness setup moves to `tests/e2e/support/harness-support.mjs`, used by the roads, nature, buildings, places
  and viewer harnesses. The viewer keeps its own enriched fixture builder; no harness behavior changes.
- No new decision record: this implements the accepted ADR [0040](../decisions/0040-tests-next-to-their-code.md) layout
  without changing the product's offline contract.

## History

- 2026-11-29 (review round): restored the removed case's offline reload after the shell-only update, with a
  stored-archive assertion that fails when that cache is dropped on the click. The plan now records that the issue's "17
  cases / 268 s CI" was an earlier count: this branch point declared 15 cases (30 project results) and measured 364.67 s
  wall. (#578)
- 2026-11-29: merged six whole-app cases into three named replacements, moved pure tests next to their code, extracted
  the shared harness support, proved every replacement with a mutation in a disposable copy, and recorded indicative
  before/after timing below. No timeout or worker setting was raised; no test was skipped or loosened.

  Removed cases and the named replacements that keep their assertions:

  | Removed browser case                                                                        | Named replacement                                                                                                                                                                     |
  | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `a new release waits for a click, then replaces the page without downloading the map again` | `a new release waits for a click, then replaces the map and its caches` — first phase: no archive download; click; offline reload renders the reused map and keeps its stored archive |
  | `an update removes the old release, and a new map replaces the old one and works offline`   | `a new release waits for a click, then replaces the map and its caches` — second phase: new map replaces the archive cache; offline reload renders it                                 |
  | `an open edit blocks the update`                                                            | `unfinished work blocks the update until it is saved or undone` — open edit disables Update and Cancel re-enables it                                                                  |
  | `edits that could not be saved block the update`                                            | `unfinished work blocks the update until it is saved or undone` — failed save disables Update, shows the hint, then undo re-enables                                                   |
  | `a tampered update is refused, and the working copy keeps working offline`                  | `a tampered or corrupt update is refused, and the working copy keeps working` — tampered shell bytes                                                                                  |
  | `a corrupt new map is refused, and the old map keeps working offline`                       | `a tampered or corrupt update is refused, and the working copy keeps working` — corrupt archive; old caches; offline reload                                                           |

  Each mutation below was applied alone to a copy under `.build/scratch`, built with `npm run pretest:e2e`, run with
  `E2E_PORT=<unique> npx playwright test tests/e2e/offline.spec.mjs --grep '<replacement>' --project=root-desktop --reporter=line`,
  and deleted after the run. `free -h` showed at least 3 GiB available before every browser run, and no two browser runs
  overlapped. Every attempt made the named replacement fail at the assertion shown.

  | Mutation in the disposable copy                                                     | Replacement failure                                                                                                           |
  | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
  | Ignore `editing.hasUnappliedEdit` in `src/app.js`                                   | `unfinished work…` failed `expect(page.locator('#update-app')).toBeDisabled()` during an open edit; button was enabled        |
  | Ignore `drafts.hasOnlyInMemoryChanges()` in `src/app.js`                            | `unfinished work…` failed the same `toBeDisabled()` after `Draft not saved`; button was enabled                               |
  | Skip shell hash verification in `src/sw.js`                                         | `a tampered or corrupt update…` expected `The update failed. This version keeps working.`; received `A new version is ready.` |
  | Skip archive hash verification in `src/sw.js`                                       | `a tampered or corrupt update…` expected the same failure message; received `A new version is ready.`                         |
  | Make `obsoleteCacheNamesOf` return `[]` in `src/offline/offline-cache.js`           | `a new release waits…` expected 2 caches; received 5                                                                          |
  | Make `offerUpdate` activate without a click in `src/offline/offline-install.js`     | `a new release waits…` expected `#update-app` visible; it was hidden after automatic takeover                                 |
  | Delete the reused archive cache on update click in `src/offline/offline-install.js` | `a new release waits…` expected stored archive entries > 0 after the shell-only offline reload; received 0                    |

  An initial setup attempt for the open-edit proof never reached a test because the copied app resolved `platform` one
  level above the symlink. That attempt is not proof; the runner was corrected and the proof above was rerun. All seven
  final logs end with `PLAYWRIGHT_EXIT=1` and `COPY_DELETED=true`.

  Timing used one machine (16 CPUs, AMD Ryzen 7 5700U with Radeon Graphics, 14 GiB memory), `E2E_WORKERS=2`, the default
  software renderer, and the same JSON reporter for both runs. `free -h` showed 6.6 GiB available before the baseline
  and 4.8 GiB before the final run. The issue's 268 s CI figure counted an earlier 17 cases; the branch point here
  declared 15 cases, and the measured local baseline below is 364.67 s wall, not a repeat of that CI measurement.

  | Run    | Command                                                                                                                          | Project results | Sum of result durations | Playwright `stats.duration` | Wall time |
  | ------ | -------------------------------------------------------------------------------------------------------------------------------- | --------------- | ----------------------- | --------------------------- | --------- |
  | Before | `env E2E_WORKERS=2 npx playwright test tests/e2e/offline.spec.mjs --reporter=json` on HEAD (release `817643f7edc87de8`)          | 30 passed       | 707249 ms               | 363085.347 ms               | 364.67 s  |
  | After  | `env E2E_WORKERS=2 npx playwright test tests/e2e/offline.spec.mjs --reporter=json` after the change (release `15b432f2c29591c8`) | 24 passed       | 591335 ms               | 305517.735 ms               | 308.25 s  |
  | Change |                                                                                                                                  | -6              | -115914 ms              | -57567.612 ms               | -56.42 s  |

  The suite now declares 12 cases instead of 15, with two project results each. These figures are indicative of this
  machine and this run, not a benchmark.

  The shared harness refactor was run separately after the rebuild, with default one worker: roads passed 6/6 on
  `root-desktop` with 6 intentional desk-only skips on `pages-mobile`; green and water passed 2/2 with 2 intentional
  skips; buildings passed 2/2 with 2 intentional skips; places passed 3/3 with 3 intentional skips; viewer passed 16/16
  with no skips. There were no unexpected failures. `make verify PKG=apps/editor` passed 429 tests with 0 failures.
  (#578)
