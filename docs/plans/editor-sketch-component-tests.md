# Task: Editor sketch component tests

Issue: `#577`, part of `#455`. The issue and its sub-issues hold scope, status and dependencies; this plan holds their
history.

## Context

The issue's "4 cases / 105 s CI" was an earlier count: at this branch point the sketch suite declared three whole-app
cases, and its measured local baseline was 109.84 s wall. One case repeated early startup only to check that taking a
resolved sketch back restores the field item. This step moves that check to the code that owns it and keeps the two
whole-app journeys: desk export/resolution and the phone deletion mark. It measures the result on the same machine with
the same worker count.

## Decisions

- `resolvesFieldItem` and `finishedFieldItem` move from `app.js` to `apps/editor/src/editing/field-resolution.js`, with
  direct tests beside them. Product behavior is unchanged.
- `taking a resolved change back brings its sketch back` is removed. Its named replacements are the unit case
  `an outline is resolved by drawing on its own layer, not by saving the sketch itself`, the component browser case
  `a saved sketch waits in Changes and opens through its callback`, and an undo/re-resolve assertion inside the existing
  whole-app journey `a sketch and a note travel to the desk, and the sketch is resolved there`.
- The component browser harness mounts only `ReviewPanel` on a small document with fixture-city sources through the
  shared `tests/e2e/support/harness-support.mjs`. It loads no `app.js`, source bundle or basemap archive.
- The whole-app journey reopens Changes after undo, because `showSessionChange` closes panels. It checks that the
  restored sketch is visible beside the note, then resolves it again and exports, so the original desk assertions still
  run after the added undo step.
- No contract or product behavior changes, so no new decision record is needed. One browser declaration is removed and
  one is added; `browser-jobs.json` stays at 15.
- No timeout or worker setting was raised, and no test was skipped or loosened.

## History

- 2026-11-29: implemented the replacements, proved each with one mutation in a disposable copy under `.build/scratch`,
  measured before/after timing, and ran the final checks. An intermediate whole-app run expected three pending changes
  after undo; the correct count is two (restored sketch plus note), and Changes must be reopened after
  `showSessionChange`. That assertion was corrected now, not weakened. (#577)

  Removed case and its named replacements:

  | Removed browser case                                   | Named replacement                                                                                                   | What it keeps                                                                                                       |
  | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
  | `taking a resolved change back brings its sketch back` | `an outline is resolved by drawing on its own layer, not by saving the sketch itself` (unit)                        | Only the active layer's new object resolves a sketch; its own saved sketch does not                                 |
  | `taking a resolved change back brings its sketch back` | `a saved sketch waits in Changes and opens through its callback` (component browser)                                | A saved sketch is listed under From the field, can be exported, and reaches `onFieldItemChosen`                     |
  | `taking a resolved change back brings its sketch back` | `a sketch and a note travel to the desk, and the sketch is resolved there` (whole-app, added undo/re-resolve block) | The toast Undo restores the sketch through `app.js`; it is visible again, changes count, and re-resolves for export |

  Each mutation below was applied alone to a copy under `.build/scratch`. Unit work ran in that copy; browser work
  rebuilt it with `npm run pretest:e2e` and ran one test with `E2E_WORKERS=1`, a unique `E2E_PORT` and the line
  reporter. `free -h` showed at least 3 GiB available before every browser run, no two browser runs overlapped, and
  every copy was deleted after its run. The mutation logs are kept under `.build/sketches-timing/mutations`.

  | Mutation in the disposable copy                             | Replacement failure                                                                                                                |
  | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
  | Ignore `activeLayerId` in `src/editing/field-resolution.js` | The unit case `an outline is resolved...` failed at line 35: expected `false`, received `true` for a sketch drawn on another layer |
  | Remove `open.onclick` in `src/editing/review-panel.js`      | The component case failed `#chosen-item` expected the sketch ID, received `""`                                                     |
  | Make `restoreItem` a no-op in `src/app.js`                  | The whole-app journey failed `#field-items` expected `Playground`, received only `Note on Town parkThe park is biggerDismiss`      |

  Every attempt ended nonzero (`UNIT_EXIT=1` or `PLAYWRIGHT_EXIT=1`) and ended with `COPY_DELETED=true`.

  Timing used one machine (16 CPUs, AMD Ryzen 7 5700U with Radeon Graphics, 14 GiB memory), `E2E_WORKERS=2`, the default
  software renderer, and the JSON reporter for both runs. `free -h` showed 6.1 GiB available before the baseline and 6.4
  GiB before the final run. The issue's 105 s CI figure counted an earlier four cases; the branch point here declared
  three cases, and the local baseline below is 109.84 s wall, not a repeat of that CI measurement.

  | Run    | Command                                                                                                                                                   | Project results | Sum of result durations | Playwright `stats.duration` | Wall time |
  | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ----------------------- | --------------------------- | --------- |
  | Before | `env E2E_WORKERS=2 npx playwright test tests/e2e/sketches.spec.mjs --reporter=json` on HEAD (release `15b432f2c29591c8`)                                  | 6 (4 passed)    | 180904 ms               | 107178.383 ms               | 109.84 s  |
  | After  | `env E2E_WORKERS=2 npx playwright test tests/e2e/sketches.spec.mjs src/editing/review-panel.browser.test.js --reporter=json` (release `1cddcbff3ed653d6`) | 6 (5 passed)    | 118764 ms               | 75069.394 ms                | 76.49 s   |
  | Change |                                                                                                                                                           | 0               | -62140 ms               | -32108.989 ms               | -33.35 s  |

  The after command includes the new component file so the replacement is measured, not just the smaller whole-app file.
  The suite still declares three cases and produces six project results; the desk-only case's phone skip is gone, so
  five results pass and one is skipped. These figures are indicative of this machine and this run, not a benchmark.

  Final checks: `make verify PKG=apps/editor` passed 432 tests with 0 failures. The component browser case passed 2/2
  (both projects); `tests/e2e/sketches.spec.mjs` passed 3 results with one intentional desk-only phone skip. The browser
  list stayed at 242 tests in 22 files and `browser-jobs.json` stayed at 15. (#577)
