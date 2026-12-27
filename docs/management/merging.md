# Merging and working with the owner

The owner reviews visible Feature outcomes and is rarely online. Agents prepare work to be merge-ready, merge only what
is explicitly permitted, and ask the owner as little as possible, in writing, on GitHub.

- [Who merges what](#who-merges-what)
- [Opening a PR from a cloud session](#opening-a-pr-from-a-cloud-session)
- [Approval of app-authored PRs](#approval-of-app-authored-prs)
- [Stacks](#stacks)
- [Branches and CI load](#branches-and-ci-load)
- [Commit authorship](#commit-authorship)
- [Standing owner decisions](#standing-owner-decisions)
- [Asking the owner](#asking-the-owner)

## Who merges what

- Anything that goes to the default branch: the owner approves, then the agent merges a PR or a whole stack at once with
  `gh stack merge`.
- Bug and Task PRs into a Feature or Hotfix branch: the agent merges them itself once local tests and CI pass.
- Never close an Epic.
- A Feature handoff is a green `CI gate`, a ready PR and a status comment on the Feature issue. A Feature PR opens as a
  draft (`gh pr create --draft`); mark it ready (`gh pr ready`) only when its Tasks and Bugs are merged, review findings
  are fixed and the whole Feature works, with a staging link and a short "what changed / where to look" note.
- The owner reviews visible outcomes on staging, not every Task PR: ask only for a ready Feature PR with new visible
  work, say what to inspect, and check earlier approvals first. If it is already reviewed and done, close it with
  evidence instead of asking again.
- PRs opened by other people are never merged or changed.

## Opening a PR from a cloud session

A cloud session's GitHub access acts as the owner, so never open a PR there with `gh` or the API: the owner would be its
author, and cannot approve it. Push the branch, then have
[bot-pull-request](../../.github/workflows/bot-pull-request.yml) open the draft as the bot. Always start it on `main`;
no other branch can use the bot's key ([why](../decisions/0058-cloud-sessions-act-as-the-bot-through-a-workflow.md)).

1. Write the description from [the template](../../.github/pull_request_template.md) to a file, then start the run. All
   inputs together may hold 65,535 characters, and they appear in the public run log.

   ```sh
   jq -n --arg branch "<branch>" --arg base main --arg title "<title>" --rawfile body <file> \
     '{ref: "main", return_run_details: true, inputs:
       {operation: "open", branch: $branch, base: $base, title: $title, body: $body, test_run: "false"}}' |
     gh api -X POST repos/ivanov-gv/cg-map/actions/workflows/bot-pull-request.yml/dispatches --input -
   ```

   `base` is the Feature branch for a Task or Bug. With `test_run: "true"`, the default, it checks the request and opens
   nothing.

2. The answer holds `workflow_run_id`. The run takes under a minute; read its result, then the PR:

   ```sh
   gh api repos/ivanov-gv/cg-map/actions/runs/<run ID> --jq '{status, conclusion}'
   gh api "repos/ivanov-gv/cg-map/pulls?state=open&head=ivanov-gv:<branch>" --jq '.[] | {number, html_url, author: .user.login}'
   ```

   If it failed, the reason is an annotation on its job:

   ```sh
   gh api repos/ivanov-gv/cg-map/actions/runs/<run ID>/jobs --jq '.jobs[] | select(.conclusion == "failure") | .id'
   gh api repos/ivanov-gv/cg-map/check-runs/<job ID>/annotations --jq '.[].message'
   ```

3. When the PR is ready by [the rules above](#who-merges-what), mark it so. The workflow checks only that it is the
   bot's own open PR; whether the work is ready is your judgement:

   ```sh
   gh api -X POST repos/ivanov-gv/cg-map/actions/workflows/bot-pull-request.yml/dispatches \
     -f ref=main -F return_run_details=true -f 'inputs[operation]=ready' -f 'inputs[pull_request]=<number>' \
     -f 'inputs[test_run]=false'
   ```

Never submit a review from a cloud session: GitHub would record it as the owner's approval.

Running `open` again for the same branch and base returns the PR that the bot already opened and changes nothing. If the
workflow is unavailable, push the branch and give the owner the title and description instead of opening the PR
yourself.

## Approval of app-authored PRs

The owner approves before the agent merges anything into `main`. For a PR opened with the app token, the owner's GitHub
"Approved" review is that approval. Before the agent merges, verify that:

1. the author is the app;
2. `ivanov-gv` has an APPROVED review and no later review requests changes;
3. `CI gate` is green.

Merge with squash and `--match-head-commit`. If the content changed after the approval, ask again. Comments, reactions
and inference are not approval. Merge a stack only when every PR in it is approved.

## Stacks

- Create or extend a stack only with `gh stack init`, `gh stack add` and `gh stack submit`. Hand-opened PRs are not
  stack members (`stack: null`); check with
  `gh api -H "X-GitHub-Api-Version: 2026-03-10" repos/ivanov-gv/cg-map/pulls/<n> --jq .stack`.
- Merge a stack once: `gh stack merge <stack> --yes --squash`. It merges the top PR asynchronously and squash-merges
  every open PR below it. `gh pr merge`, the legacy `PUT .../merge` and `update-branch` return 403 for stacked PRs.
- Link the stacked Features of one Epic with `gh stack link <bottom PR> ... <top PR>` so they merge together. It moves
  the bottom PR's base to `main` unless you pass `--base <branch>`: name the base for a stack that sits on another
  project's branch. Merge a stack only once every PR in it is ready for review and its CI gate passes.
- A PR outside the stack that is retargeted to `main` needs `git merge main` and a push to start CI.

## Branches and CI load

- Never rebase a published branch. Push stack branches as plain fast-forwards and carry fixes upward with `git merge`.
- Open and push PRs one at a time, wait for the GitHub run queue to clear, and run no browser tests in parallel.
  Parallel full-CI retargets cause runner contention and hours of delay.
- The 420 s run budget includes runner queueing. If a gate fails only on "Run budget", rerun the whole run, one PR at a
  time, never only the gate job.

## Commit authorship

Agent and developer commits are authored and committed by
`ai-contributor-helper[bot] <267270064+ai-contributor-helper[bot]@users.noreply.github.com>`. Set it per command with
the `GIT_AUTHOR_*` and `GIT_COMMITTER_*` environment variables; do not change the repository's Git config. The owner
co-author trailer is `Co-authored-by: Gennadij Ivanov <86804723+ivanov-gv@users.noreply.github.com>` (the GitHub
no-reply address, never a private email). Put the trailers in every developer brief, check `git log --format='%an %ae'`
before pushing, and re-author unpushed commits when wrong; never rewrite pushed history.

## Standing owner decisions

- **Local Docker:** anything may run, at any time, in local Docker (act runs, test suites). Shared LAN hosts are for
  previews and the home watcher, never heavy work.
- **`ci-approval` gate:** do not add reviewers or remove the gate; only the owner may add one
  ([how it works](../runbooks/release.md#pull-requests)).
- **Package releases belong to the lead:** [releasing packages](../runbooks/release.md#who-decides-a-package-release).

## Asking the owner

- Answer the owner's questions first and decide routine details yourself. Ask only for choices that change what the map
  shows or that invent a value.
- Ask on the issue or PR, tagging @ivanov-gv, never in a terminal that nobody watches; keep working on something else
  meanwhile. Record answers given in chat on the issue.
- Give counts, named examples, two options and a recommendation. Keep it to a few lines, one topic and at most one
  question.
- Write timestamps in UTC. Read replies with `gh api repos/<repo>/issues/<n>/comments --jq '.[-3:][] | …'`; for
  deployment counts, query by commit SHA.
- Freeze a lower Feature that shares files with an upper one before the upper one is reviewed. Every Task ends with
  `make check`.
