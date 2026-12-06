# Core concept app

Read [README.md](README.md), [JavaScript](../../docs/engineering/javascript.md), [UI](../../docs/engineering/ui.md), and
[readability](../../docs/engineering/readability.md).

- Import only packages/map-core/src/index.js. No editor/web implementation, local helper modules, storage or product
  workflows. Keep one map and simple independent concept controls. Builds default to the exact map-core, map-data and
  map-contracts pins in package.json through tools/core-root.mjs, tools/data-root.mjs and tools/contracts-root.mjs; no
  build defaults to another project's repository folder
  ([ADR 0053](../../docs/decisions/0053-core-demo-builds-use-pinned-packages.md)).
- The plain build is the owner-approved preview. `dev` and ci-publish Pages serve that same pinned artifact; after
  merge, compare it with `.build/approved-site/` and verify `.build/approved-site.SHA256SUMS`. There is no separate
  fixture, preview or release-build mode. To review unreleased work, publish a `0.0.0-dev.<commit>` package and pin it.
- Verification targets (`verify`, `test`, `e2e`, `e2e-built`) use the same package roots as the build. A local package
  candidate may be selected explicitly for comparison; production and Pages use the manifest pins. Tests must never read
  another project's repository files. Browser journeys use real entity IDs from the pinned catalog so a fixture cannot
  pass as the approved map.
- tests/pinned-core.mjs, tests/pinned-data.mjs and tests/pinned-contracts.mjs resolve those pins. Their paths stay in
  tests/ because platform's pin checks name that folder; the other unit tests sit next to their src/ and tools/ code.
  tests/lint-config.test.mjs also stays there because it checks the app-owned lint config. Bump a pin only in its own
  change after a package release; never point tests at repository data/, packages/map-core or packages/contracts/.
- Browser journeys are e2e/*.spec.js beside src. Build artifacts carry neither tests nor the pinned helpers.
- Use local assets and relative URLs; show async and map failures. Keep touch targets and visible keyboard focus.
- This project owns `eslint.config.mjs`: lint runs from here over source, tools, tests, journeys and app config files
  recursively. Current journeys live in `e2e` beside src and are covered by that recursive glob. Runtime and tool
  helpers keep the 80-line function budget for both `.js` and `.mjs`; Node globals cover `.mjs` tools, tests and
  journeys. Only `*.test.js` paths take the documented long-test exception.
- This is an independent project: its Makefile, e2e and ci-apps-core-demo pipeline are its own. Local
  `make verify PKG=apps/core-demo` and `make -C apps/core-demo e2e` are optional for iterating; the pre-push hook runs
  the checks selected by the pushed diff (no browser suites, `make check` on failure). GitHub's PR run gates the merge.
  Inspect desktop and phone previews through `make -C apps/core-demo dev` while iterating.
