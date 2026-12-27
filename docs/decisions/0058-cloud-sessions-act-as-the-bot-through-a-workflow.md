# 0058: Cloud sessions act as the bot through a workflow

## Status

Accepted.

## Context

The owner approves pull requests that the app `ai-contributor-helper[bot]` opened, and GitHub lets nobody approve their
own. A cloud session has no bot token: its GitHub access acts as the owner, so a pull request it opens has the owner as
author, which GitHub never changes. Giving a session the App's private key would let any code it runs act as the bot for
as long as the key lives.

## Decision

- [bot-pull-request](../../.github/workflows/bot-pull-request.yml) opens a draft pull request, or marks the bot's own
  draft ready for review. A session starts it with `workflow_dispatch` through the REST API. It does nothing else: no
  edits, comments, approvals or merges.
- The App's private key is a secret of the `ai-contributor` environment, which accepts only the branch `main`. A
  workflow changed on another branch can name the environment, but GitHub refuses that job before it starts.
- The workflow mints a token for one run, limited to this repository. Opening gets `pull-requests: write` and
  `contents: read`. Marking ready also gets `contents: write`, because GitHub's `markPullRequestReadyForReview` refuses
  a token without it. GitHub does not document that; several projects report it. Every action in the workflow is pinned
  by commit, because the job's environment holds the key.
- Inputs are data. They reach [the tool](../../platform/tools/bot-pull-request.mjs) through environment variables and
  leave it only as JSON to the GitHub API. No step checks out or runs the requested branch.
- The test run does every check with the read-only workflow token and changes nothing. `CI gate` calls it when the
  workflow or its tool changes. It never holds the key, because every branch can use the `test-run` environment.

## Consequences

- Whoever can start workflows here can have the bot open a pull request from any branch of this repository. `main` still
  requires `CI gate` and the owner's approval.
- GitHub cannot tell the owner from a cloud session that acts as the owner. It refused such a session's approval of a
  pull request that the session had opened as the owner; it would accept one of the bot's. Only the rule in
  [merging](../management/merging.md#opening-a-pr-from-a-cloud-session) that agents never review forbids that.
- Minting the token, opening a pull request and marking one ready need the key, so they run only from `main`. The first
  real runs after a change to those steps are their proof, as with publishing.
- While a `ready` run lasts, its token could push to unprotected branches. Only the pinned actions and the tool on
  `main` can use it, and the action revokes it when the job ends.
- A pull request opened with the App's token starts CI, which one opened with the workflow's own token would not.
- The environment's branch rule is a setting outside the repository, so no test can check it. The
  [setup steps](../runbooks/release.md#the-bots-key) add the rule before the key.
