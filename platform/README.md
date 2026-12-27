# Platform

Ownership: platform/reliability team.

- `tools/serve.py`: local range-capable web server; defaults to dist/web; `--app` serves another project's artifact and
  `--path-prefix` also serves it under a URL prefix; `--tls-directory` serves HTTPS with the files below.
- `tools/lan_certificate.py`: issues an HTTPS certificate from a private authority in `~/.config/lan-ca`, for anything
  on your LAN: `python3 platform/tools/lan_certificate.py --output-directory <dir> --host nas.lan --host 192.168.1.5`.
  It refuses names the authority cannot cover. See
  [installing the editor](../apps/editor/README.md#install-on-your-devices).
- `tools/check-repo.mjs`: repository documentation, layout, and boundary checks.
- `tools/verify.mjs`: `make verify PKG=<path>` dispatch to the owning component's checks.
- `tools/bot-pull-request.mjs`: opens a draft pull request or marks one ready as the bot, for
  [cloud sessions](../docs/management/merging.md#opening-a-pr-from-a-cloud-session).
- `tools/format-markdown.mjs`: fix authored Markdown with markdownlint/Prettier and regenerate agent rules; see
  [Markdown checks](../docs/runbooks/development.md#markdown-checks-and-formatting).
- `tools/dev-port.mjs`, `tools/worktree.sh`: per-worktree ports and isolated checkouts for parallel sessions.
- `agents/`: agent harness. `guidelines.json` maps docs/engineering to `.claude/rules`; `gen-agent-rules.mjs` generates
  them. There are no agent hooks; the compliance reviewer comes from the personal agents plugin. See
  [engineering guidelines](../docs/engineering/README.md).
- `git-hooks/`: pre-commit and pre-push backstops, enabled by `make setup`. Pre-commit rejects commits in the main
  checkout (`tools/require-worktree.sh`). Pre-push uses `tools/pre-push-plan.mjs` with `tools/ci-plan.mjs` to check only
  the pushed folders, and falls back to `make check` plus Go checks if the diff or planner fails.
- `hosting/`: Caddy examples for standalone artifact hosting.
- `pages/`: compatibility redirects and old-worker retirement shipped with the web artifact.
- `tests/`: HTTP transport, deployment compatibility, agent harness, git hooks, and Markdown tooling tests.

GitHub workflows and CODEOWNERS live in `.github/`, the location required by GitHub. Platform owns their execution and
permission model. Web/data owners remain responsible for their checks and build behavior.

## Browser image

[browser-image](browser-image/Dockerfile) is what browser jobs and local workflow runs execute on, released on its own:
[the decision](../docs/decisions/0007-browser-test-image.md) and [how to release it](../docs/runbooks/release.md).
