# Dev environment and releases

Decision: [ADR 0005](../decisions/0005-packages-releases-and-dev-pages.md). In short, merging shows work on the dev
environment, and only a release creates a version.

## Dev environment

GitHub Pages is the dev environment, and there are no pre or prod environments yet:
<https://ivanov-gv.github.io/cg-map/>

| Path          | Shows                                                           |
| ------------- | --------------------------------------------------------------- |
| `/`           | A page to choose from                                           |
| `/web/`       | The public map                                                  |
| `/editor/`    | The layer editor, installable from here                         |
| `/core-demo/` | Approved map-core concept viewer built from its pinned packages |

Every merge to main updates it, with no tags or releases:

1. A push to main starts [ci-publish](../../.github/workflows/ci-publish.yml), which builds each app the change affects
   into an image in GHCR, tagged by commit SHA and `main`, with a moving `dev` tag beside them:
   `ghcr.io/ivanov-gv/cg-map/<app>`. The image label `org.opencontainers.image.revision` names the commit the tag was
   built from; a new moving tag needs one full publish first ([TESTING](../../.github/TESTING.md#test-run-mode)). It
   runs no tests, because the PR run already tested this content. The nightly run of
   [ci-nightly](../../.github/workflows/ci-nightly.yml) tests main.
2. The `pages` job in ci-publish builds the dev site from source (all three apps) and pushes the image
   `$IMAGE_REPOSITORY/dev-pages:<sha>` with a moving `$IMAGE_REPOSITORY/dev-pages:dev` tag beside it. When ci-publish
   completes successfully on main, [cd-dev-pages](../../.github/workflows/cd-dev-pages.yml) is triggered via
   `workflow_run` — it pulls the image by commit SHA, extracts the site, and deploys. CD only runs for a successful push
   build on main, never for a CI test run or any other run. A deploy replaces the whole site, so it always takes all
   three. All three apps use their exact package pins, as described below.

### Contracts in app builds and tests

All three apps use their exact core, data and contracts pins in every build:

- **Web and Editor:** plain local `build` and `dev`, CI artifacts, Pages builds, tests and releases resolve their
  packages from each app's exact pins. Their release targets refuse another core root.
- **Core-demo:** plain `build` is the owner-approved preview; `dev`, tests and Pages use the same pinned packages.
  Platform's `build-web` sets data and contracts from its own pins and calls apps/web's `build-pinned-core` target for
  Web's core pin. A producer change reaches an app after a package release and pin bump.

To review unreleased work in Core-demo, publish and pin its exact `0.0.0-dev.<commit>` package version rather than using
another project's repository folder ([ADR 0053](../decisions/0053-core-demo-builds-use-pinned-packages.md)).

### Backend contracts

services/backend consumes no map-core or map-data package. Its `make -C services/backend generate` takes the shared
proto from this commit and honours `MAP_CONTRACTS_ROOT` through its own resolver. `generate-check`, `generate-release`
and `build-release` take the exact `@ivanov-gv/map-contracts` pin installed by `make setup` and refuse another root;
regular Go builds compile the committed bindings and need no installed package. CI's `make -C services/backend check`
does not call `generate-check`, so it does not compare those bindings with the pin; run `generate-check` or
`build-release` after a contracts pin bump when that comparison is wanted.

Cross-project release candidates are a related but separate mode: `make -C tests verify MAP_CONTRACTS_VERSION=<version>`
installs that package and points the shared integration helper at it. See
[Releasing map-contracts](#releasing-map-contracts).

To put back an older build, dispatch cd-dev-pages with the commit to roll back to (within the last 10 builds — the
rollback window). A failed deploy does not affect `CI gate`, so check it after merging. To republish after a failed
merge run, use "Re-run failed jobs" on that run.

To manually deploy a specific commit (rollback or promotion), dispatch cd-dev-pages with that commit:

```sh
gh workflow run cd-dev-pages.yml --ref main -f test_run=false -f commit=<full SHA on main>
```

The commit must be on main and have a `dev-pages:<commit>` image that has not been cleaned up (ci-publish keeps the last
10 versions — the rollback window). After an image is cleaned up, rebuild it first with ci-publish's `commit` input,
then dispatch cd-dev-pages. Every commit deploys its own version; an older push does not overwrite a newer site. Find a
qualifying commit with
`gh run list --workflow ci-publish.yml --branch main --status success --json headSha --jq '.[0].headSha'`.

To run one locally: `docker run -p 8080:8080 ghcr.io/ivanov-gv/cg-map/editor:main`.

## Pull requests

A PR run starts with the `ci-approval` environment gate, which passes automatically until the owner adds required
reviewers; adding a reviewer later needs no workflow change. While the gate waits, it uses no minutes, and a new push
replaces the waiting run. To approve a run that requires approval, use the run's page on GitHub, or:

```sh
gh api repos/ivanov-gv/cg-map/actions/runs/<run ID>/pending_deployments \
  -f state=approved -f comment=Ready -F "environment_ids[]=$(gh api repos/ivanov-gv/cg-map/environments/ci-approval --jq .id)"
```

`CI gate` is required, so auto-merge waits for it.

### The bot's key

[bot-pull-request](../../.github/workflows/bot-pull-request.yml) opens pull requests as `ai-contributor-helper[bot]` for
[cloud sessions](../management/merging.md#opening-a-pr-from-a-cloud-session). It needs one environment, which only the
owner can set up. Restrict the branches before adding the key, so that no other branch can ever read it:

1. In the repository, open Settings → Environments → New environment and name it `ai-contributor`.
2. Under "Deployment branches and tags", choose "Selected branches and tags" and add one rule: ref type Branch, name
   `main`. Add no custom protection rule: this job records no deployment, so GitHub would fail it.
3. Under "Environment variables", add `AI_CONTRIBUTOR_CLIENT_ID` with the Client ID from the App's settings page. The
   token action replaced the App ID with it.
4. In the App's settings, under "Private keys", generate a key. Under "Environment secrets", add
   `AI_CONTRIBUTOR_PRIVATE_KEY` with the whole `.pem` file, including its BEGIN and END lines, then delete the file.
   Never add it as a repository secret, which every branch can read.
5. Check that the App is installed on this repository with read and write access to Contents and Pull requests.

To replace the key, generate a new one, update the secret, run the workflow once, then delete the old key in the App's
settings. If a key may have leaked, delete it there first: that stops it at once.

## Who decides a package release

The lead decides when to release `@ivanov-gv/map-core`, `map-contracts` and the other packages, follows the runbooks
below and records the release in the PR or issue. The owner said, "you're the only one who works with cg-map in general,
releases are yours to hold": no permission request is needed. If a tool blocks a release step, the lead asks the owner
on the issue.

- Release when a stack step needs it, after the runbook checks. Merge producer and consumer steps bottom-up and release
  between them; a pin-bump-only commit that was agreed needs no new approval.
- Consumers pin published versions and upgrade in their own PRs. Batch related changes into one version (for example
  bridges and railways in one contracts version), and never mix a release with a consumer pin bump.
- Push a tag through the repository's normal pre-push checks, never an ad-hoc `--no-verify` push.

## Releasing map-core

A version is a tag and a release, in that order. Release only a commit on main whose CI run selected map-core: CD takes
the dev package CI published for that commit, changes nothing but its version, and refuses a commit that is not on main.

```sh
git tag map-core/v0.2.0 <commit on main>
git push origin map-core/v0.2.0
gh release create map-core/v0.2.0 --verify-tag --generate-notes
```

The release starts [cd-map-core](../../.github/workflows/cd-map-core.yml). A push of the tag alone starts nothing. Use a
prerelease for a release candidate: `map-core/v0.2.0-rc.1` with `--prerelease` publishes under `next`, so a plain
install can never get it. A final version publishes under `latest`. A published version cannot be changed: fix forward
with a new one.

`0.1.0` is the one exception: it was published by hand once, because releases need core to exist before apps can pin it.

## Releasing map-data

Release only a commit on main whose CI run selected data: a merge that changes data publishes `@ivanov-gv/map-data` as
`0.0.0-dev.<commit>` under the `dev` tag when ci-publish's plan selects data. A versioned release promotes that dev
package without rebuilding. Before tagging a data release, run the integration suite against the exact dev package being
promoted:

```sh
make -C tests verify MAP_DATA_VERSION=0.0.0-dev.<commit on main>
```

That command installs the package from GitHub Packages and points the whole suite, including the web build, at it. The
suite still tests HEAD data by default. A HEAD-only contract that fails against the release is a release finding; do not
skip or loosen the test to make the promotion green.

```sh
git tag map-data/v0.1.0 <commit on main>
git push origin map-data/v0.1.0
gh release create map-data/v0.1.0 --verify-tag --generate-notes
```

The release starts [cd-map-data](../../.github/workflows/cd-map-data.yml). A tag push alone starts nothing. Use a
prerelease such as `map-data/v0.2.0-rc.1` with `--prerelease` to publish under `next`; a final version publishes under
`latest`. A published version cannot be changed: fix forward with a new one. The commit must be on main.

`0.1.0` is the one exception: its package was built from commit `51a8feb` of `feature/337-data-package`, its data
content is identical to main `0a74bd8`, and the lead published it on 2026-11-22. It has no tag and started no CD. It
predates the complete tool set and caller-supplied contract locations, and a published version cannot be changed.
`make -C tests verify MAP_DATA_VERSION=0.1.0` against the integration tests at `edbf441` showed six failures:

- `tests/integration/contracts.test.mjs:26` — the package has no `tools/check-data.mjs`.
- `tests/integration/editor-bundle.test.mjs:13` — the tool cannot find the `editor-bundle.schema.json` contract.
- `tests/integration/editor-bundle.test.mjs:31` — the same missing contract breaks the manifest contract check.
- `tests/integration/editor-bundle.test.mjs:57` — the same missing contract breaks the source-set refusal check.
- `tests/integration/editor-changeset.test.mjs:15` — the package has no `tools/apply-changeset.mjs`.
- `tests/integration/entity-identity.test.mjs:12` — the package has no `tools/check-data.mjs`.

Those lines describe the suite at `edbf441`; later call sites pass a contract URL that `0.1.0` also accepts. These are
findings about the immutable package, not tests to skip. Later versions ship the imported tools and take their contract
location from the caller.

App and platform hosting tests read only that pinned package, so a data-only change selects no app or platform pipeline.
Each application bumps its own pin in its own change, as map-core upgrades do; a pin bump changes that workspace's
entries in `package-lock.json` and selects that app's pipeline plus platform's pin checks, because the planner compares
the lockfile at base and head. A hoisted or unreadable lockfile change still selects every pipeline. The three-app
command is only an optional example:

```sh
npm install --workspace apps/web --workspace apps/editor --workspace apps/core-demo \
  --save-exact @ivanov-gv/map-data@0.2.0
```

## Releasing map-contracts

A contract change publishes a dev package when ci-publish's plan selects contracts, then a versioned release promotes it
without rebuilding. Publishing checks registry auth with `npm whoami` first, because `--dry-run` skips auth, so a test
run fails when a real publish would. The repository package stays `0.0.0-dev`, so it can never satisfy a consumer's
exact pin. Before tagging a release, test the exact dev package with the integration suite:

```sh
make -C tests verify MAP_CONTRACTS_VERSION=0.0.0-dev.<commit on main>
```

That command installs the package from GitHub Packages and points every contract read in the suite, including the web
build, at it. Data validation still reads contracts at HEAD by default; a contract that fails against the promoted
package is a release finding, not a test to skip.

```sh
git tag map-contracts/v0.1.0 <commit on main>
git push origin map-contracts/v0.1.0
gh release create map-contracts/v0.1.0 --verify-tag --generate-notes
```

The release starts [cd-map-contracts](../../.github/workflows/cd-map-contracts.yml). A tag push alone starts nothing.
Use a prerelease such as `map-contracts/v0.2.0-rc.1` with `--prerelease` to publish under `next`; a final version
publishes under `latest`. A published version cannot be changed: fix forward with a new one. The commit must be on main.

`0.1.0` is the one exception: it was published by hand once on 2026-11-22, because the pinned consumers need a version
that exists before CI can publish a contracts release. It was packed from `feature/340-contracts-package`; its schemas,
fixtures and proto are identical to main `0a74bd8`. A contract-only change selects contracts, data, tests and platform,
not app pipelines.

## Releasing the browser image

[platform/browser-image](../../platform/browser-image/Dockerfile) holds the tools for browser jobs and local runs:
[the decision](../decisions/0007-browser-test-image.md). A merge that changes it publishes
`ghcr.io/ivanov-gv/cg-map/browser-ci:<commit>`. To release it, use the Playwright version it contains, then the next
revision:

```sh
git tag browser-image/v1.66.1-r1 <commit on main>
git push origin browser-image/v1.66.1-r1
gh release create browser-image/v1.66.1-r1 --verify-tag --title "browser-image 1.66.1-r1" --notes "<what changed>"
```

The release starts [cd-browser-image](../../.github/workflows/cd-browser-image.yml), which refuses a version that does
not match the image's Playwright, or one that already exists. To start using it, change the pin in the Makefile and the
browser jobs in one PR.

## Upgrading an app to a new core

All three apps use their exact released core pin in every build. A core source change reaches them only after a package
release and an app pin update; the app's lockfile change selects its pipeline and platform's pin checks:

```sh
npm install --workspace apps/editor --save-exact @ivanov-gv/map-core@0.2.0
```

To try a release candidate, pin its exact version in a branch and run that app's build and tests. An unreleased package
preview uses its published `0.0.0-dev.<commit>` version. A core merge alone does not change any app's dev artifact or
tests; going back means pinning an earlier package version.

## Offline app updates

The web app checks its service-worker registration once when the page loads or reloads. It schedules no background
polling and does not check on tab focus or connectivity changes. Worker scripts and their imported release manifest
bypass the HTTP cache. Installation fetches the entire replacement shell with cache reload requests before calling
skipWaiting. A failed installation keeps the current worker and offline shell.

On activation, the worker claims its clients and starts navigation of open app tabs to their existing URLs, including
query and fragment. Navigation is deliberately not awaited inside activation: its fetch must wait for activation to
finish. First installation does not reload the page. Successful updates remove obsolete shell caches, preserving the
verified map archive in OPFS. Automatic reload resets in-memory selections and route endpoints.

Browser acceptance exercises a real two-release HTTP host with long-lived HTTP caching, multiple tabs, unchanged worker
code with a changed imported manifest, an incomplete update, and offline reopening. The editor's own updates are
described in [its README](../../apps/editor/README.md#offline-and-updates).

## Another host

Any image above serves its app on port 8080. Caddy examples are in platform/hosting. The Go host can serve dist/web with
its -dir option; it is independent of Pages.

## Devices that used the old site

The web app used to live at the root, and a browser that visited it keeps that worker, which can answer for every path
under `/cg-map/`. If `/editor/` or `/web/` shows an old page on such a device, clear the site's data. That also removes
editor drafts on this origin, so export them first.
