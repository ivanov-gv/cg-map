# Current architecture

This is a monorepo of mostly independent projects. Source boundaries follow ownership; deployments consume built
artifacts rather than repository folders.

## Independent projects

Each project stands on its own: its own Makefile, build, run, lint and tests, its own instructions, and its own CI
pipeline. A change to one project runs only that project's pipeline, plus those of projects that consume a contract it
changed.

| Project            | Own Makefile targets                               | CI pipeline       |
| ------------------ | -------------------------------------------------- | ----------------- |
| apps/web           | verify, build, build-release, dev, dev-mock, e2e   | ci-apps-web       |
| apps/editor        | verify, build, build-release, dev, e2e             | ci-apps-editor    |
| apps/core-demo     | verify, build, dev, e2e                            | ci-apps-core-demo |
| packages/map-core  | verify                                             | ci-map-core       |
| packages/contracts | verify                                             | ci-contracts      |
| data               | verify, check, build-data, build-canonical-archive | ci-data           |
| services/backend   | verify, check, build, generate                     | ci-backend        |
| platform           | verify, agent-rules, worktree                      | ci-platform       |
| tests              | verify                                             | ci-tests          |

Projects depend on each other only through these concrete contracts:

| Contract                                       | Producer           | Consumers                                                                                              |
| ---------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------ |
| Published `@ivanov-gv/map-core` package        | packages/map-core  | every app build; platform via web's pin                                                                |
| Web pinned `@ivanov-gv/map-core`               | packages/map-core  | every Web build; tests/ integration build-web via Web's pin                                            |
| Published `@ivanov-gv/map-data` package        | data               | every app build; platform hosting tests; services/backend's bus routes                                 |
| Published `@ivanov-gv/map-contracts` package   | packages/contracts | every app build, map-core tests, backend generate/release and platform hosting tests                   |
| Reviewed sources, release archive and imagery  | data               | published map-data package, data checks and cross-component tests                                      |
| Shared formats and schemas at HEAD             | packages/contracts | data validation, tests/ integration and backend dev generation                                         |
| Relief sources; temporary report               | data               | data checks, tests; packages/map-core through the archive's relief layers                              |
| Editor source bundle                           | data               | apps/editor tests via the pin, integration tests at HEAD by default, an exact release during promotion |
| Place test fixture                             | data               | apps/web browser tests via the pin                                                                     |
| Built web artifact, dist/web                   | apps/web           | platform hosting tests, tests                                                                          |
| Built web artifact, dist/web                   | apps/web           | the dev Pages site                                                                                     |
| Go host `run` target                           | services/backend   | apps/web `dev`                                                                                         |
| Static host and per-worktree ports             | platform           | apps/web, apps/editor, apps/core-demo                                                                  |
| Shared ESLint rules, platform/eslint-rules.mjs | platform           | packages/map-core, data, packages/contracts, platform, tests, apps/web, apps/editor, apps/core-demo    |

services/backend also hosts dist/web and reads the release at runtime. That is a runtime contract only: its tests use a
synthetic artifact, so it has no pipeline dependency on either. The tests project exists to check these contracts, so it
is the one project that may import other projects' code.

Rules:

- The root Makefile holds repository-wide tasks only: setup, hooks, checking every project, CI planning, workflow test
  runs. It may call a project's check targets; it never calls a project's build or run targets directly.
- A project never runs another project's checks or tests. Applications never import each other.
- One PR changes one app, or platform alone, so each CI run stays fast. Split cross-app work into stacked PRs; a stacked
  PR whose base adds another app's changes needs a new CI run after that base merges. Run each app's full tests in
  shards: no selective test runs, and no raised or wave-counted time budget
  ([ADR 0041](../decisions/0041-app-owned-browser-shards.md)).
- Web and Editor each keep all Data-related code in an app-owned data-client layer (build-time views and runtime
  methods) built on what map-data releases. A view the apps need that Data does not publish lives there, shaped as the
  next Contracts or Data proposal, and moves to Data later; it never reads another project's folder.
- Shared transport code says `vehicle`; `bus` belongs in a bus-source layer or an example. Build no train support until
  a real feed exists.
- A new dependency between projects needs a row above, and a rule in platform/tools/ci-plan.mjs that runs the consumers
  when the producer changes. Runtime-only contracts are the exception. The shared ESLint rules
  ([ADR 0043](../decisions/0043-project-owned-eslint-configurations.md)) are a development dependency recorded above;
  the planner selects the projects whose configs exist in the checkout: the six non-app projects and all three apps. A
  project's config selects that project's verify; an app config also selects the app's folder, whose workflow runs its
  browser shards. The planner has no lint-only folder. The root `eslint.config.mjs` is retired, so a change to that path
  selects only platform's hook and layout checks.
- Each browser app owns its browser suite and shard counts; the planner only selects folders. See
  [web instructions](../../apps/web/AGENTS.md), [editor instructions](../../apps/editor/AGENTS.md) and
  [workflow testing](../../.github/TESTING.md#on-github).
- A project's tests read only its own files or an exact published version of another project, never another project's
  HEAD. A change in one project never requires test changes in another. For example, app and platform hosting tests pin
  `@ivanov-gv/map-data`; app, map-core and backend contract reads in tests pin `@ivanov-gv/map-contracts`. The scoped
  exceptions are `tests/`, the cross-project integration project: it reads contracts at HEAD through one helper by
  default, and a release is tested against the exact version it publishes by setting the data and contracts versions;
  `platform/tools/phone-tags.mjs`, which platform's tag check and both apps' own unit tests read at HEAD while no
  runtime app imports it; and development tooling: the six non-app configs and all three apps read
  `platform/eslint-rules.mjs` at HEAD through their own configs. It is repository tooling like the ESLint binary and its
  plugins, not runtime data; a pinned package would need a release for each rule change. Owner approval for this narrow
  exception is requested in the #458 PR ([ADR 0043](../decisions/0043-project-owned-eslint-configurations.md)).

### Core modes

All three apps own one resolver, `tools/core-root.mjs`, and honour `MAP_CORE_ROOT`; their builds and tests default to
the exact pinned `@ivanov-gv/map-core` version. Web and Editor release builds refuse another core root. Core-demo's
plain build is the approved preview, and its `dev` and ci-publish Pages builds use the same pinned packages. Platform's
hosting-test web build calls apps/web's `build-pinned-core` target for Web's pin. The tests/ integration build calls
that target, and map-core integration assertions inspect the resulting artifact rather than importing a core source
tree. See [ADR 0052](../decisions/0052-builds-use-their-pinned-packages.md) and
[ADR 0053](../decisions/0053-core-demo-builds-use-pinned-packages.md).

### Map data modes

Map data reaches an application or its integration tests in three distinct ways:

1. Every app build and test, and the platform hosting-test web build, reads the exact `@ivanov-gv/map-data` release
   pinned in its owning manifest, resolved by a pinned-data helper. A data-only change selects no app or platform
   pipeline; an app sees it after a package release and pin bump.
2. Web and Editor's `build-release` targets use those same package pins; no production app release exists yet, so this
   is a local release-candidate command, not CD. The map-data release CD promotes data packages and is not an app
   release mode.
3. Cross-project integration tests read repository data and tools at HEAD through one helper, which honours
   `MAP_DATA_ROOT`. Before promoting a release, the same suite installs the exact data package and points that helper at
   it, so the release is tested as published.

All app builds and platform hosting tests read installed packages; only default integration tests read repository data
and tools together. The published package ships every tool those tests import. Tools that validate or bundle sources
take their contract location from the caller and never resolve a repository-only contract path. See
[releasing map data](../runbooks/release.md#releasing-map-data).

### Contract modes

Shared formats reach app and integration consumers in three operative modes; backend generation has its own split below:

1. App tests and builds, and platform's hosting-test web build, read the exact `@ivanov-gv/map-contracts` release pinned
   in their owning manifest. Each app resolver uses its own pinned-contracts helper; Web and Editor test targets set
   `MAP_CONTRACTS_ROOT` explicitly, while Core-demo uses its pinned default. Platform uses its own helper. A
   contract-only change selects no app pipeline.
2. Every app build, including ci-publish's `pages` job and the content cd-dev-pages deploys, reads its exact
   `@ivanov-gv/map-contracts` pin. Each app has one build resolver that honours `MAP_CONTRACTS_ROOT`; no app resolver
   defaults to repository contracts. Backend dev generation has a like resolver in `tools/contracts-root.sh`. No
   production app release exists yet.
3. Cross-project integration tests read repository contracts at HEAD through one helper, which honours
   `MAP_CONTRACTS_ROOT`. Before promoting a release, `tests/` installs the exact package and sets
   `MAP_CONTRACTS_VERSION` so the whole suite tests the candidate.

`map-core` reads contracts only from tests, so it stays pinned. services/backend owns a fourth mode: dev generation
reads HEAD through `tools/contracts-root.sh` and honours `MAP_CONTRACTS_ROOT`, while `generate-check`,
`generate-release` and `build-release` read the exact pin and refuse another root. Regular Go builds and tests use
committed bindings and a checked-in fixture, so they need no installed package. CI's backend check does not call
`generate-check`, so it does not compare those bindings with the pin; enforcing that comparison in CI would require
installing the pin there. Data validation reads HEAD contracts through its own producer path. See
[releasing map contracts](../runbooks/release.md#releasing-map-contracts).

To add a project, create its folder, Makefile, tests, README.md and AGENTS.md and its `ci-<name>.yml` pipeline, then
register it: `PROJECTS` and `test-ci-*` in the root Makefile, `components` in platform/tools/verify.mjs, `FOLDERS` and a
rule in platform/tools/ci-plan.mjs, a job and gate entry in ci-pr-checks.yml, and platform/tools/check-repo.mjs. A
browser app also joins `BROWSER_PROJECTS`, and the app lists in platform/tools/serve.py and dev-port.mjs. It never gets
a slot in an existing project's Makefile, tests or pipeline.

## Implemented stack

| Concern         | Implementation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web             | Plain JavaScript ES modules, HTML/CSS; MapLibre GL JS 5.12.0                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Vector map      | PMTiles v3, PMTiles JS 4.3.0, precomputed MVT                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Directory       | GeoJSON snapshot with browser-side search                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Point selection | Feature details and From/To endpoints in browser session state                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Routing         | FOSSGIS/OSRM car + foot APIs; local representative bus-pattern search with up to one transfer                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Satellite       | Local bounded zoom-17 WebP sample and preview                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Offline         | Service worker/Cache Storage for shell; OPFS for verified archive                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Data pipeline   | Node 24, geojson-vt 4.0.2, vt-pbf 3.1.3; Python PMTiles, optional osmium/Shapely                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Backend         | Independent Go module with ConnectRPC and protobuf transport definitions: static artifact host, map layers API (TileJSON + vector tiles from the release archive), live ePodgorica vehicle API with movement directions, a ConnectRPC stream of complete live states (`LiveService/Watch`); all live APIs share one check of ePodgorica, web config (`config.json`). `cmd/watcher` runs at home and sends live reports to the Encore service in `services/backend/encore`, which keeps the live state in Redis and serves the same stream |
| Delivery        | ci-publish builds the dev image `dev-pages:<sha>` with `version.json`; cd-dev-pages deploys it to Pages on successful main pushes. Workflow changes make `CI gate` test changed `ci-*` workflows and dispatch/wait for changed `cd-*` workflows: [workflow testing](../../.github/TESTING.md). PR checks have a time budget: aim 5 minutes, limit 7                                                                                                                                                                                       |
| Verification    | ESLint, markdownlint/Prettier, Node tests, Python unittest, Playwright; separate Go vet/lint/test/build                                                                                                                                                                                                                                                                                                                                                                                                                                   |

- `services/backend/cmd/watcher`: the program at home that sends live reports to the Encore service.
- `services/backend/encore`: the live service on Encore, a module of its own
  ([ADR 0055](../decisions/0055-the-encore-part-is-its-own-module.md)).

The Go server is optional. When the app is served by it, `config.json` selects server mode and the app reads layers from
its API. Static hosts such as GitHub Pages serve the artifact's own `config.json`, which selects mock mode: the current
static data (the release archive read directly). `?api=server|mock` overrides either. See
[backend](../../services/backend/README.md). There is no editorial API, database, self-hosted routing engine, editorial
system, or server-side search today. Web reads live transport from the backend stream at
`https://<backendDomain>/cgmap.live.v1.LiveService/Watch`; its host config carries the backend's bare hostname, and the
dev Pages deployment writes it from the `BACKEND_DOMAIN` GitHub variable into `config.json`. Route planning uses
external car/foot routing and local dated bus patterns; see [routing behavior](../ui-ux/features/routing.md).

## Ownership boundaries

- packages/map-core: shared map lifecycle, cartography, satellite/POI rendering, projection, hit testing and overlays.
- apps/web: public UI, client search, routes, transport, offline behavior, web assembly, and browser acceptance.
- apps/editor: separately built source editor. It exports reviewable changesets and never writes sources itself.
- apps/core-demo: minimal consumer exposing shared capabilities without importing either application.
- services/backend: server implementation; future editorial/auth/search capabilities when required.
- data: acquisition, source snapshots, imagery/provenance, quality, tile generation, data releases. Canonical map-data
  structure (13 files, per-file ownership, checks, cross-file ID resolution) is documented in
  [docs/map-data/data-structure.md](../map-data/data-structure.md).
- packages/contracts: formats shared across producers and consumers.
- platform: hosting, CI/deployment, local infrastructure, repository enforcement.
- tests: cross-component contract and artifact integration. Each browser app owns its browser acceptance; unit tests
  stay with their components.

See [ownership](ownership.md) for teams, interfaces, and future split triggers.

## Build and runtime flow

1. data/sources and data/imagery hold reviewed editable inputs. data/artifacts/release.json identifies the current
   content-addressed archive and checksum.
2. data/tools validates sources against provenance and shared contracts. Full geography regeneration is an explicit,
   separate operation.
3. apps/web/tools/build.mjs copies public assets and discovers runtime modules recursively with the reviewed data
   release into dist/web, preserving nested paths. finalize.mjs derives the offline shell from that artifact and
   generates its manifests ([ADR 0045](../decisions/0045-build-derived-web-shell.md)).
4. A PR's CI tests the assembled artifact at / and /cg-map/, including real archive download and offline reload. The
   nightly run does the same on main.
5. A merge to main triggers ci-publish, whose `pages` job builds all three apps from source, writes version.json with
   the commit SHA, and pushes the image as `dev-pages:<sha>`. Every app uses its pinned packages. When ci-publish
   completes successfully on main, cd-dev-pages is triggered via `workflow_run`, pulls the image by commit SHA, extracts
   the site, and deploys it to GitHub Pages. CD never runs for a CI test run, a dispatched CI run, a failed or cancelled
   run, or any branch but main. Source files, docs, datasets used for generation, and backend code are excluded.

The web app runs at /cg-map/web/, and owns only that path's worker. No deployment redirect or web asset tree is
committed in repository root.

## Browser dependencies

app.js orchestrates startup, directory state and controller wiring. place-selection.js owns selected objects and
deferred camera/focus transitions; location-controls.js owns in-memory positioning; offline-controls.js presents archive
actions. place-details.js renders card/results content, map-selection.js resolves hits, and public-map-layers.js
installs app-owned overlays. status-messages.js is pure wording. interface.js owns the overlay dock, compact mobile
search, focus, and visible-viewport geometry. Map gestures are MapLibre's own, unchanged
([ADR 0015](../decisions/0015-maplibre-gestures-unchanged.md)). app.js imports the map-core entry and the public
workflow modules. offline.js imports core.js for formatting; core.js has no local imports. The map-core package imports
no app code. app-updates.js checks for releases once per page load or reload; sw.js installs a complete replacement
shell before activating and reloading open tabs. sw.js imports its generated offline manifest. Web owns its runtime
import, dynamic-import and gesture checks in apps/web/tools/runtime-modules.mjs; Platform no longer reads Web source for
those rules. Platform still selects Web builds for hosting and package checks.

Shared place categories live in the published contract; integration tests verify UI categories agree. Data validation
never imports web code. The backend module builds without npm or raw datasets.

## Known limits

Incomplete coverage, legacy geometry identity, GIS topology, imagery rights, browser eviction, phone GPU performance,
archive retention, and larger editorial workflows remain documented in [technical debt](technical-debt.md).

Further reading: [web guide](../../apps/web/README.md), [data pipeline](../runbooks/data.md),
[release](../runbooks/release.md), [testing](../verification/testing.md), and
[historical implementation guide](historical-implementation-guide.md).

## Live transport

See [transport behavior](../ui-ux/features/transport.md). Web reads live vehicle and car-park state from the backend's
ConnectRPC `cgmap.live.v1.LiveService/Watch` method, defined in the shared protobuf contract. Every message contains the
complete state rather than a delta; each new message replaces the previous one
([ADR 0054](../decisions/0054-live-data-is-a-stream-of-complete-states.md)). Vehicle positions are interpolated between
samples and removed when their trust deadline expires. Live data is separate from offline map packages.

## Additional browser artifacts

apps/core-demo and apps/editor build their own artifacts, dist/core-demo and dist/editor. Pages publishes all three
apps, each under its own path. Core-demo's plain build, dev server and Pages artifact use its exact package pins.
[source editor](../../apps/editor/README.md) verifies a data-owned hash-pinned source bundle and edits it by layers,
each with the source files that belong together ([ADR 0038](../decisions/0038-editor-layers-span-files.md)). It never
writes sources: it exports changesets, which the data-owned importer applies. It installs on the owner's devices from a
local HTTPS server and then runs offline, keeping its map archive whole in a cache of its own and answering range reads
from that copy. Both consume the [map-core contract](../../packages/map-core/README.md), with local assets and relative
URLs.
