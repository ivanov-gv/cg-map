# Task: Editor viewer component tests

Issue: `#574`. The issue holds scope, status and dependencies; this plan holds its history.

## Context

The Editor's ten viewer cases each started the whole app, loaded the pinned source bundle and basemap archive, and
repeated that startup in both browser projects before checking one component. ADR
[0040](../decisions/0040-tests-next-to-their-code.md) puts tests next to the code they test; the roads, buildings and
places plans already showed how to mount real components on a bare map. This step does the same for the viewer, keeps
the two journeys that need the assembled app, and measures the cost before and after on one machine.

## Decisions

- `tests/e2e/support/viewer-harness.mjs` serves a small document from the Editor's own origin with one mount named by
  the test: `overlay`, `workspace` or `objects`. The browser-side module imports the same components and layer behaviors
  as `app.js`, but never loads `app.js`, the source bundle or the basemap archive. The fixture city supplies sources.
- Eight removed cases have named replacements in `src/source-data/source-overlay.browser.test.js`,
  `src/app/workspace-panels.browser.test.js` and `src/map-tools/object-list.browser.test.js`. Two cases stay whole-app
  in `e2e/viewer.spec.js`: full-bundle metadata selection and rejection of tampered source bytes. The metadata case
  keeps one satellite assertion so the app's own button wiring stays covered; the component case still checks drawing
  through its harness handler.
- Browser-free parsing and status logic moves beside its code: the corrupt visibility level has a unit test in
  `src/map-tools/working-map.test.js`, and status wording comes from the new `src/app/status-messages.js` seam shared by
  `app.js`, the harness and `src/app/status-messages.test.js`. A component browser case keeps the removed case's UI
  wiring: the error stays visible while the chosen layer and its inspector still work. No behavior changes.
- The harness adds fixture places `node/21` (level 4 at `at(12, -12)`) and `node/22` (level 3 at `at(-12, 12)`), and
  uses the Editor's reading of the shared visibility contract: levels 1 to 5 at zoom 12, 14, 15, 16 and 17, with
  fallback 5. No test reads repository data or contracts HEAD.
- The resumed-move case restores a draft, leaves Browse with its band intact, then discards it, as the removed whole-app
  case did. Restored drafts have no undo history, so the harness calls `discardAll()`; the assertion is about published
  zoom bands, not an undo stack.
- `WorkingMap.show` receives features grouped by `sourceFile`, as in `app.js`, and the attribution element sits outside
  `<main>` with `z-index: 2` so the phone workspace panel remains clickable. The harness sets layer-button pressed state
  and keeps a draft error visible while a layer works, matching the app. The load-sensitive centre-click helper still
  waits for rendered geometry and scrolls before clicking; no timeout or worker setting was raised.
- No new decision record: this implements the accepted layout in ADR 0040.

## History

- 2026-11-29: moved eight viewer cases out of `tests/e2e/viewer.spec.mjs`, kept two whole-app journeys, added unit
  coverage for the parsing and status logic, proved each replacement with a mutation, and recorded timing below. A
  review round restored the whole-app case's Browse and error/mode assertions in their component replacements and tagged
  the viewport-dependent workspace case; the figures below come from the final run.

  Assertions removed from the whole-app spec and where they are now checked:

  | Removed case                                                                                 | Named replacement                                                                                                                                                                                                                                                                                                                                                                    |
  | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | `source viewer selects polygons and lines from full source geometry, and toggles satellite`  | `src/source-data/source-overlay.browser.test.js` → `source overlay selects polygons and lines from full source geometry, and toggles satellite`                                                                                                                                                                                                                                      |
  | `workspace keeps the map and layer when its available space changes`                         | `src/app/workspace-panels.browser.test.js` → `workspace keeps the map and layer when its available space changes`                                                                                                                                                                                                                                                                    |
  | `hollow POI guides preserve public icons and labels, and hidden objects never take taps`     | `src/source-data/source-overlay.browser.test.js` → `hollow POI guides preserve public icons and labels, and hidden objects never take taps`                                                                                                                                                                                                                                          |
  | `applied changes use amber guides, refresh normal rendering, and undo restores green`        | `src/source-data/source-overlay.browser.test.js` → `applied changes use amber guides, refresh normal rendering, and undo restores green`                                                                                                                                                                                                                                             |
  | `every file keeps normal cartography and guide-off hits require rendered geometry`           | `src/source-data/source-overlay.browser.test.js` → `every file keeps normal cartography and guide-off hits require rendered geometry`                                                                                                                                                                                                                                                |
  | `a resumed shared-location move installs its public zoom bands with guides off`              | `src/source-data/source-overlay.browser.test.js` → `a resumed shared-location move installs its public zoom bands with guides off`                                                                                                                                                                                                                                                   |
  | `a corrupt saved visibility level reports an error while the active mode remains consistent` | `src/map-tools/working-map.test.js` → `a saved place with visibility level 99 is refused by name without changing the map`; `src/app/status-messages.test.js` → `the status describes the active layer independently of an error shown beside it`; `src/source-data/source-overlay.browser.test.js` → `a corrupt saved visibility level keeps the error beside a usable active mode` |
  | `Objects list follows guide visibility for below-threshold POIs`                             | `src/map-tools/object-list.browser.test.js` → `Objects list follows guide visibility for below-threshold POIs`                                                                                                                                                                                                                                                                       |

  Each mutation below was applied alone in a disposable copy under `.build/scratch`, with the original restored after
  the run and the scratch directory deleted afterwards. The first attempts against the line-394 preview paint and one
  line-486 variant unexpectedly passed, so they were discarded; only the failing mutations count as proof.

  | Mutation in the disposable copy                                                          | Replacement that failed                                                                                                                         |
  | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
  | `#drawInsteadOfBasemap` returns before drawing previews in `working-map.js`              | `source overlay selects polygons and lines…`                                                                                                    |
  | `showPanel(null, opener)` in `workspace-panels.js`                                       | `workspace keeps the map and layer…`                                                                                                            |
  | POI guide `circle-opacity` changed from `0` to `1` in `source-overlay.js`                | `hollow POI guides preserve public icons…`                                                                                                      |
  | `overlayCollection` forced to `objectState: 'editable'` in `source-overlay.js`           | `applied changes use amber guides…`                                                                                                             |
  | Preview layers given `fill-opacity: 0.5` in `working-map.js`                             | `every file keeps normal cartography…`                                                                                                          |
  | `#installWorkingPlaceBands` early-returns on restored features in `working-map.js`       | `a resumed shared-location move installs its public zoom bands…`                                                                                |
  | Harness Browse calls `workingMap.hide()` in `viewer-harness-browser.mjs`                 | `a resumed shared-location move installs its public zoom bands…`                                                                                |
  | `WorkingMap.show` swallows the validation error in `working-map.js`                      | `a saved place with visibility level 99 is refused by name…` and `a corrupt saved visibility level keeps the error beside a usable active mode` |
  | `ObjectList.render` assigns `this.entries = []`                                          | `Objects list follows guide visibility for below-threshold POIs`                                                                                |
  | `layerStatusOf` returns `browseStatus` even with an active layer in `status-messages.js` | `the status describes the active layer independently of an error shown beside it`                                                               |
  | `elementById('satellite').onclick` left unset in `app.js`                                | `real source viewer has every layer of its bundle and selects full source metadata` (satellite assertion)                                       |

  Timing used one machine (16 CPUs, AMD Ryzen 7 5700U with Radeon Graphics, 14 GiB memory), `E2E_WORKERS=2`, the same
  JSON reporter and `/usr/bin/time -f 'wall_seconds=%e'` for both runs. `free -h` showed at least 4 GiB available before
  each browser run, and no two browser runs overlapped.

  | Run    | Test command                                                                                                                                                                                                 | Project results | Sum of `results[].duration` | Playwright `stats.duration` | Wall time |
  | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- | --------------------------- | --------------------------- | --------- |
  | Before | `env E2E_WORKERS=2 npx playwright test tests/e2e/viewer.spec.mjs --reporter=json`                                                                                                                            | 20              | 669770 ms                   | 342380.578 ms               | 344.41 s  |
  | After  | `env E2E_WORKERS=2 npx playwright test e2e/viewer.spec.js src/source-data/source-overlay.browser.test.js src/app/workspace-panels.browser.test.js src/map-tools/object-list.browser.test.js --reporter=json` | 20              | 478055 ms                   | 252530.614 ms               | 254.65 s  |
  | Change |                                                                                                                                                                                                              | 0               | -191715 ms                  | -89849.964 ms               | -89.76 s  |

  Both runs have 20 project results (10 logical cases across two projects), so the totals compare like with like. The
  four browser files passed 20/20 with `E2E_WORKERS=2`. `make verify PKG=apps/editor` passed 423 tests with 0 failures,
  and a clean build produced release `df4cfc6115061f93`. `browser-jobs.json` stays at 15; with `E2E_WORKERS=2`,
  `E2E_PHONE=tagged --list --shard=i/N` gives 11 cases on shards 1 to 8 and 10 on shards 9 to 15, while `E2E_PHONE=all`
  gives 17 and 16 respectively. Every shard still has cases in both phone modes. (#574)

- 2026-11-29: A follow-up review found that the moved satellite case only exercised the harness handler. Added one
  satellite assertion to the retained whole-app metadata journey, proved it by leaving `app.js`'s `#satellite` click
  handler unset in a disposable copy, and re-ran the viewer journey and source-overlay browser test. No timing figures
  were re-measured.
