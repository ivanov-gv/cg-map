# Task: Editor nature component tests

Issue: `#576`, part of `#455`. The issue and its sub-issues hold scope, status and dependencies; this plan holds their
history.

## Context

The Editor's two nature browser cases each started the whole app, loaded the pinned source bundle and basemap archive,
and repeated that startup before checking one component. Together they took 81 s of CI machine time in the `#455` plan.
ADR [0040](../decisions/0040-tests-next-to-their-code.md) puts tests next to the code they test; the roads, buildings
and places slices showed how to mount a real component on a bare map without `app.js`. This step moves both cases onto
the green and water components without changing Editor behavior.

The scope stays in `apps/editor`. Files owned by Feature `#543` (`src/layers/roads`, `buildings`, `settlements`,
`relief`, `places`, `shared`, `inspector-editing.js` and `tests/e2e/version5.spec.mjs`) and the viewer Task files are
read but not changed. No case in this slice needs one of them: the harness uses the existing roads host helpers
unchanged, as the earlier pilots do.

## Decisions

- `tests/e2e/support/nature-harness.mjs` routes a small HTML document from the Editor's own origin and mounts either the
  green or the water behavior, the inspector, edit session, changeset and overlays on a bare map. It reads the Editor's
  fixture city and its own layer rules. It never loads `app.js`, the full source bundle or the basemap archive.
- The harness includes the fixture files a component reads as context, but draws and picks only the active layer's files
  and context files. For water it renders joints through the existing `roadsJointsToShow` helper, so the joint source is
  the same one the whole app uses.
- Browser-free hole and water rules go into unit tests beside their source: `layer-green.test.js`, `water-joins.test.js`
  and `layer-water.test.js`. The existing `tests/water-joints.test.mjs` moves next to `water-joins.js`. Only what needs
  a real browser stays in `green.browser.test.js` and `water.browser.test.js`: taps, map gestures, tool buttons, mode
  bars, inspector facts and a real changeset export from the mounted component.
- Both component cases keep the desktop-only skip. No whole-app nature journey remains, because startup, layer switching
  and the phone layout are covered by other whole-app journeys and neither case below depends on them.
- Timing uses the same machine and `E2E_WORKERS=2` before and after, with Playwright JSON durations summed plus wall
  time. No timeout or worker count is changed.
- Every removed case is replaced by a named test that fails when the old behavior is broken. Each proof is a mutation in
  one disposable copy under `.build/scratch`, run one at a time and deleted after its failure is recorded.
- No new decision record: this follows the accepted layout in ADR 0040.

## History

- 2026-11-29: measured the unmodified `nature.spec.mjs` baseline before any source change. From `apps/editor`, with
  `free -h` showing 7.0 GiB available on a 16-thread AMD Ryzen 7 5700U with 14 GiB memory, the command
  `/usr/bin/time -f 'WALL_SECONDS=%e' env E2E_WORKERS=2 npx playwright test tests/e2e/nature.spec.mjs --reporter=json`
  passed both desktop cases and skipped both phone cases in **47.94 s wall**; the JSON `duration` fields sum to **74,217
  ms** (green **44,445 ms**, water **29,484 ms**, phone skips **288 ms**). The artifact was built first from the pinned
  core, data and contracts roots. (#576)

- 2026-11-29: moved both cases to the component tests, deleted `tests/e2e/nature.spec.mjs`, and ran the moved specs with
  `E2E_WORKERS=2`: **2 passed, 2 skipped**. `make verify PKG=apps/editor` passed **425 tests, 0 failures**. The first
  attempt failed before the test run because this shell had system ESLint 6.4.0 and no pinned local ESLint;
  `npm ci --ignore-scripts` in the worktree restored the pinned 10.13.0, after which the same make target passed. The
  browser declaration count is unchanged at **248 tests** with `E2E_PHONE=all` and **164 tests** with
  `E2E_PHONE=tagged`; only the file count rose from 17 to 18 because one whole-app spec became two colocated specs. All
  15 shards were listed in both phone modes before and after with `E2E_WORKERS=2`: 17 tests on shards 1–8 and 16 on 9–15
  in `all`, 11 on shards 1–14 and 10 on shard 15 in `tagged`. `browser-jobs.json` stays at 15. (#576)

- 2026-11-29: timing on this shared machine was noisy, so these local numbers are indicative, not a measured CI saving;
  CI time is measured on the Feature PR. The first same-machine pair put the unmodified `HEAD` baseline from the earlier
  entry (**47.94 s wall**, **74,217 ms** of JSON duration) against the first after run (**55.25 s wall**, **80,199 ms**;
  green 42,937 ms, water 36,323 ms, skips 939 ms): the new tests were slower there. A later adjacent pair ran `HEAD`
  from a scratch copy with the same built artifact and the new tests from the worktree back to back, both with
  `E2E_WORKERS=2` and the same reporter, with `free -h` showing 3.9 GiB and 3.4 GiB available: `HEAD` took **88.45 s
  wall** and **133,957 ms** of JSON duration (green 82,533 ms, water 50,515 ms, skips 909 ms), and the new tests took
  **66.67 s wall** and **101,199 ms** (green 53,042 ms, water 47,335 ms, skips 822 ms). That later pair suggests about
  25% less wall and JSON time, while the earlier pair does not; workers, timeouts and scope were unchanged in both.
  (#576)

  Each mutation below was applied alone in a disposable copy under `.build/scratch/cg-map`, built from the pinned roots,
  and observed to fail the named test; every copy was deleted after its failure was recorded. The unit proofs were run
  before the browser proof for the same mutation where both are listed.

  | Mutation in the disposable copy                         | Replacement that failed                                                                                                                                                                       | Exact failure                                                                                                                                                                                          |
  | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | `renderHoles` button no longer calls `edit.setGeometry` | `each hole has a named remove button that takes that ring out`, `a park gets a hole and loses it again, and a new area is drawn`                                                              | `layer-green.test.js:74`: actual `null`, expected the polygon without its hole; `green.browser.test.js:28`: `#edit-facts` expected `"Holes 0"`, received `"Area 1440 m² (−23 m²)Holes 1"`              |
  | `statusOfLooseEnd` reports a loose end as `'joined'`    | `a waterway joins another that has its point and the shore it ends on, and a spring is loose`, `a stream keeps its join with the lake and is reversed, and the sea follows a moved coastline` | `water-joins.test.js:24` and `:67`: expected `['deadEnd', 'joined']`, received `['joined', 'joined']`; `water.browser.test.js:24`: the joint poll received the same wrong pair                         |
  | `coastFollowers` omits the municipality                 | `the sea, country, sea border and municipality all follow a moved coastline`, `a stream keeps its join with the lake and is reversed, and the sea follows a moved coastline`                  | `layer-water.test.js:48`: `municipalities.geojson relation/90 should follow`; `water.browser.test.js:67`: `expect(operation, 'municipalities.geojson relation/90').toBeDefined()` received `undefined` |
  | `Reverse flow` sets the unchanged geometry              | `a stream keeps its join with the lake and is reversed, and the sea follows a moved coastline`                                                                                                | `water.browser.test.js:39`: `#inspector-extras` expected `"Flows into nothing yet"`, received `"Flows into Town lake"`                                                                                 |

  Assertions removed from `tests/e2e/nature.spec.mjs` and where they are checked now:

  | Removed assertion(s)                                                                                                                                                                                                                                                                | New home                                                                                                                                                                                                                                                   |
  | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | The park is titled `Town park`; `Cut a hole`, `Holes 1` and `−`, `Remove hole 1` and `Holes 0`, cutting again, Apply, drawing an area, choosing `meadow`, Apply, and an export with two rings and an added `{kind: 'meadow'}`                                                       | `src/layers/green/green.browser.test.js` → `a park gets a hole and loses it again, and a new area is drawn`; hole count, area loss, tool choice and the named remove button are also in `src/layers/green/layer-green.test.js`                             |
  | The water joints are `['deadEnd', 'joined']`; moving the lake shore makes 2 changes; the stream says `Flows into Town lake`, then `Flows into nothing yet` after `Reverse flow`; the coast is a `Coastline`, its point moves east of `-599`, and the stream ends at steps `[-9, 8]` | `src/layers/water/water.browser.test.js` → `a stream keeps its join with the lake and is reversed, and the sea follows a moved coastline`; joint status, shore following, flow lookup and joined points are also in `src/layers/water/water-joins.test.js` |
  | The ocean, `relation/1`, `derived:edge-2` and `relation/90` all contain the moved coast point                                                                                                                                                                                       | `src/layers/water/water.browser.test.js` → the same case through the exported changeset; `src/layers/water/layer-water.test.js` → `the sea, country, sea border and municipality all follow a moved coastline`                                             |
