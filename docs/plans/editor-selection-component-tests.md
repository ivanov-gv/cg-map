# Task: Editor selection component tests

Issue: `#575`, part of `#455`. The issue and its sub-issues hold scope, status and dependencies; this plan holds their
history.

## Context

Nine selection cases in `apps/editor/tests/e2e/selection.spec.mjs` each started the whole app, loaded the pinned source
bundle and basemap archive, and drove the same object-list, chooser and inspector components through a long startup. ADR
[0040](../decisions/0040-tests-next-to-their-code.md) puts tests next to the code they test; the viewer, roads,
buildings, places and nature slices showed how to mount a real component on a bare map without `app.js`.

This step leaves one whole-app pointer journey to prove the wiring between those components, and moves the other eight
cases to `apps/editor/src/map-tools/object-list.browser.test.js`. Browser-free parts of the list move to unit tests.
Editor behavior does not change: the only production change extracts the already-inline list decision into a pure seam
shared by `app.js` and the harness.

Scope stays in `apps/editor`. No file owned by Feature `#543` under `src/layers/*/version5-*.js` is touched, no data,
contracts or CI file changes, and no timeout or worker count is raised.

## Decisions

- `tests/e2e/selection.spec.mjs` keeps one tagged whole-app case, `co-located POI 1 can be selected by pointer`. It
  still proves the chooser heading and entries, session-resolved selection, inspector edit, typed-edit guard, keyboard
  open and Escape, empty-tap clear, wide-window panel preservation and the no-layer message. Every other selection case
  now mounts the components directly from `src/map-tools/object-list.browser.test.js`.
- `src/map-tools/object-list-view.js` is the pure seam for the heading, message and entries of the list. `app.js` and
  the viewer harness both call it, so the replacement cannot drift from the wiring it replaces.
- `tests/e2e/support/harness-support.mjs` is the one support module: it holds the served origin, fixture source
  conversion and component installer. The viewer harness used by workspace panels and the nature, places, roads and
  buildings harnesses all import it, along with the shared overlapping-places fixture.
- `tests/e2e/support/overlapping-places.mjs` supplies one synthetic co-located POI bundle to both the whole-app case and
  the component cases, so a replacement cannot pass by testing a different fixture.
- The viewer harness's `selection` mount adds the inspector, chooser and edit/delete/apply wiring app.js gives them. It
  reads the same pinned visibility contract and registers the same layer behaviors; it never loads `app.js`, the full
  source bundle or the basemap archive.
- All moved cases keep their `@phone` tags. Browser-free list decisions get unit tests beside `object-list.js` and
  `object-list-view.js`; only map hits, focus, panels and gestures stay in the browser file.
- Timing uses one machine, `E2E_WORKERS=2`, the JSON reporter and `/usr/bin/time -f 'wall_seconds=%e'` before and after,
  summing `results[].duration` as well as reporting Playwright's `stats.duration`. `free -h` was checked before every
  browser run, at least 3 GiB was available, and no two browser runs overlapped. Numbers are indicative of this shared
  machine, not a CI saving.
- Every removed case is replaced by a named test that fails on a mutation of the behavior it checked. Each mutation was
  applied alone in a disposable copy under `.build/scratch/cg-map`, rebuilt from the pinned roots when production code
  changed, run one at a time, and the copy was deleted after the failures were recorded.
- Three mutation rows are harness-only: 5, 7 and 8. Row 5 is now paired with a production row (11) and a retained
  whole-app assertion, so the removed stale-entry case proves that `app.js` resolves sessions too, not only the harness.
- No new decision record: this follows the accepted layout in ADR 0040.

## History

- 2026-11-29: measured the unmodified `selection.spec.mjs` baseline before any source change. An earlier attempt failed
  one case under heavy machine load and was discarded. The successful baseline from `apps/editor`, with `E2E_WORKERS=2`,
  passed all 18 project cases: JSON `results[].duration` sums to **362,375 ms**, `stats.duration` is **190,559.271 ms**
  and wall time is **192.78 s**. The artifact was built first from the pinned core, data and contracts roots. (#575)

- 2026-11-29: moved the eight non-pointer cases into `object-list.browser.test.js`, added the view seam and its unit
  tests, and reduced the whole-app spec to one case. The first moved suite exposed four harness gaps: the selection
  mount had no workspace Escape/panel wiring or Changes panel, layer changes did not enter the loading state, and the
  inspector stayed over the Tools opener on a narrow window. Fixing those in the shared viewer harness made all **18**
  moved project cases pass with `E2E_WORKERS=2`. The retained whole-app case also needed its original `#open-inspector`
  step back before Cancel; it now passes **2/2** in both projects. (#575)

- 2026-11-29: timing on this shared machine is noisy, so the pair below is indicative, not a measured CI saving. Both
  runs used the same built artifact, the same `E2E_WORKERS=2` and the same JSON reporter, with no overlapping browsers:

  | Run    | Test command                                                                                                                                                      | Project results | Sum of `results[].duration` | Playwright `stats.duration` | Wall time |
  | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | --------------------------- | --------------------------- | --------- |
  | Before | `/usr/bin/time -f 'wall_seconds=%e' env E2E_WORKERS=2 npx playwright test tests/e2e/selection.spec.mjs --reporter=json`                                           | 18              | 362,375 ms                  | 190,559.271 ms              | 192.78 s  |
  | After  | `/usr/bin/time -f 'wall_seconds=%e' env E2E_WORKERS=2 npx playwright test tests/e2e/selection.spec.mjs src/map-tools/object-list.browser.test.js --reporter=json` | 20              | 265,249 ms                  | 141,878.865 ms              | 142.99 s  |
  | Change |                                                                                                                                                                   | +2              | -97,126 ms                  | -48,680.406 ms              | -49.79 s  |

  The after run has two more project results because the retained whole-app journey is one case per project while the
  moved component file still has nine cases per project. All 20 passed. The indicative reduction is about 26% of summed
  test time and 26% of wall time despite running two more cases; CI time is measured on the Feature PR. (#575)

- 2026-11-29: every mutation below was observed to fail the named replacement. Production mutations were rebuilt from
  the pinned roots and harness mutations were routed from the scratch copy; each copy was deleted afterwards. Exact
  failures are the assertion messages from those runs:

  | Mutation in the disposable copy                                                                          | Replacement that failed                                                                                                                             | Exact failure                                                                                                                                        |
  | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `object-list-view.js`: `heading` always `viewHeading`, ignoring `candidates`                             | `co-located POI 2 can be chosen from the pointer chooser`                                                                                           | `object-list.browser.test.js:105`: `#objects-heading` expected `"Choose an object here"`, received `"Objects in view"`                               |
  | `object-list.js`: `focusFirst()` always focuses `#objects-status`                                        | `co-located POIs can each be selected with Tab and Enter or Space`, `opening Objects during mode loading focuses the first object once it is ready` | `object-list.browser.test.js:62` and `:258`: first `Overlap 1` button expected focused, received `inactive`                                          |
  | `object-list-view.js`: an ordinary view supplies no `visibleEntries()` or `unplacedEntries()`            | `the view list follows camera and layer changes and preserves unfinished edits`                                                                     | `object-list.browser.test.js:62`: `getByRole('button', {name: 'Overlap 1 · Point · feature 0'})` expected focused, `element(s) not found`            |
  | `object-list.js`: `pageSize` changed from 40 to 20                                                       | `large view lists keep every co-located object reachable on keyboard pages`                                                                         | `object-list.browser.test.js:157`: `#objects-status` expected `"1–40 of 45 objects"`, received `"1–20 of 45 objects"`                                |
  | viewer harness: `selectObject()` uses stale `entry.feature` instead of `featureForEntry(entry, session)` | `list selection keeps original references after deletion and refreshes applied names`                                                               | `object-list.browser.test.js:196`: `#selection-title` expected `"Renamed overlap"`, received `"Overlap 2"`                                           |
  | `workspace-panels.js`: `showInspector()` calls `showPanel(null)` at every width                          | `single-hit map selection preserves a utility panel on a wide window`                                                                               | `object-list.browser.test.js:207`: `#changes-panel` expected visible, received `hidden`                                                              |
  | viewer harness: an empty tap no longer clears `state.clickCandidates` or closes the chooser              | `clicking empty map clears the previous location chooser`                                                                                           | `object-list.browser.test.js:223`: `#objects-panel` expected hidden, received `visible`                                                              |
  | viewer harness: the typed-edit guard is removed from `selectObject()`                                    | `the view list follows camera and layer changes and preserves unfinished edits`                                                                     | `object-list.browser.test.js:134`: `#status` expected `"Apply or Cancel the current edit first."`, received `"Places & points · feature 1 selected"` |
  | `app.js`: the `open-objects` handler no longer calls `objectList.focusFirst()`                           | retained `co-located POI 1 can be selected by pointer` in both projects                                                                             | `selection.spec.mjs:59`: first `Overlap 1` button expected focused, received `inactive`                                                              |
  | `app.js`: the typed-edit guard is removed from `selectObject()`                                          | retained `co-located POI 1 can be selected by pointer` in both projects                                                                             | `selection.spec.mjs:50`: `#status` expected `"Apply or Cancel the current edit first."`, received `"Places & points · feature 1 selected"`           |
  | `app.js`: `selectObject()` uses stale `entry.feature` instead of `featureForEntry(entry, session)`       | retained `co-located POI 1 can be selected by pointer` in both projects                                                                             | `selection.spec.mjs:114`: `#selection-title` expected `"Renamed overlap"`, received `"Overlap 2"`                                                    |

  Assertions removed from the whole-app spec and where they are checked now:

  | Removed case                                                                          | Named replacement                                                                                       |
  | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
  | `co-located POI 2 can be selected by pointer`                                         | `src/map-tools/object-list.browser.test.js` → `co-located POI 2 can be chosen from the pointer chooser` |
  | `co-located POIs can each be selected with Tab and Enter or Space`                    | same file → `co-located POIs can each be selected with Tab and Enter or Space`                          |
  | `the view list follows camera and layer changes and preserves unfinished edits`       | same file → `the view list follows camera and layer changes and preserves unfinished edits`             |
  | `large view lists keep every co-located object reachable on keyboard pages`           | same file → `large view lists keep every co-located object reachable on keyboard pages`                 |
  | `list selection keeps original references after deletion and refreshes applied names` | same file → `list selection keeps original references after deletion and refreshes applied names`       |
  | `single-hit map selection preserves a utility panel on a wide window`                 | same file → `single-hit map selection preserves a utility panel on a wide window`                       |
  | `clicking empty map clears the previous location chooser`                             | same file → `clicking empty map clears the previous location chooser`                                   |
  | `opening Objects during mode loading focuses the first object once it is ready`       | same file → `opening Objects during mode loading focuses the first object once it is ready`             |

- 2026-11-29: `make verify PKG=apps/editor` passed **431 tests, 0 failures**, including the editor's phone-tag test.
  `npm run lint` passed. The moved browser file passed **18/18** and the retained whole-app case **2/2**, both with
  `E2E_WORKERS=2`. Declaration counts stayed unchanged: **248** tests with `E2E_PHONE=all` (17 on shards 1–8 and 16 on
  9–15) and **158** with `E2E_PHONE=tagged` (11 on shards 1–8 and 10 on 9–15), listed with `E2E_WORKERS=2` for all 15
  shards in both modes. `apps/editor/browser-jobs.json` stays at 15. (#575)

- 2026-11-29: the review round merged `origin/feature/455-editor-tests` as a merge commit, resolved the harness
  conflicts by keeping one support module, and folded `component-harness.mjs` into `harness-support.mjs`. Every harness
  now imports that module. To close the stale-entry finding, the retained whole-app journey keeps a chooser button
  captured before any edit, deletes one overlap, renames the other, applies, and clicks the captured handler after the
  layer is ready; both projects then require `Renamed overlap` from the session. The production mutation in row 11 was
  rebuilt from the pinned roots in `.build/scratch/cg-map` with `E2E_WORKERS=1`, failed at `selection.spec.mjs:114` in
  both projects, and the copy was deleted. After the merge, `make verify PKG=apps/editor` passed **433 tests, 0
  failures**, and every component browser test plus the selection journey passed **47 passed, 13 skipped** with
  `E2E_WORKERS=1`; the skips are untagged mobile cases, not failures. (#575)

- Limitation: the timing pair is from one shared development machine under varying load, so only its direction is
  reported; the mutation proofs show which named tests catch each behavior, not that every possible regression is
  covered. GitHub runs the final verification.
