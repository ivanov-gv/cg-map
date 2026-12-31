# Management

- The [management workflow](management.md) describes how work flows from the Wiki through Epics, Features, Tasks and
  Bugs to review and release.
- The wiki is the source of truth: see the note at the top of [the workflow](management.md).
- Do not invent new process. A human changes the wiki first; then an agent syncs this copy in a task that links the wiki
  change.
- The wiki is human-written: read it freely, but never edit or push to it. Propose changes as
  [Wiki proposals](#wiki-proposals) describe.

## Issue rules

Follow [GitHub Issues in the workflow](management.md#github-issues) for every issue you open or change:

- Open it with its type (Epic, Feature, Hotfix, Task or Bug), a `project/<area>` label (plus a sub-label such as
  `platform/ci` or `process` where one fits) and the current open milestone. Never add them later.
- Keep [the hierarchy](management.md#epics): an Epic holds Features and Hotfixes; a Feature has an Epic parent and holds
  only Tasks and Bugs; a Task or Bug has a Feature or Hotfix parent. Link parents as sub-issues when you open the issue.
  A Task or Bug may have only sub-tasks as children.
- A Hotfix is an issue type for a fix outside any Feature, or after its Feature merged. It may have an Epic parent or
  none, and its PR targets `main`. Tasks and Bugs may be children of a Hotfix. Never file a standalone fix as a Task or
  Bug without a Feature or Hotfix parent, and do not reopen the Feature branch for it.
- An Epic and its PRs cover one project. Split mixed work into one Feature per project under that project's Epic, with
  `blocked by` links for order. A doc belongs to the project it describes (`services/backend/README.md` is Backend), so
  a PR that edits a Web doc and a backend README is two PRs.
- Epics change with each milestone: the owner opens them and closes them when the milestone is done. Never copy an Epic
  number from a document; take the open Epic with the project's label in the current milestone. Agents never create or
  edit an Epic (only by hand).
- Set the milestone to the current open one (`gh api "repos/ivanov-gv/cg-map/milestones?state=open"`); never copy a
  milestone number from a document. Create with
  `gh api repos/ivanov-gv/cg-map/issues -f title=… -f type=… -f 'labels[]=…' -F milestone=<n>`.
- Issues hold scope, acceptance criteria, status and remaining work; split multi-PR work into sub-issues. Every PR links
  its issue (`Closes #N` or `Part of #N`). `docs/plans` holds only plan changes, reasons and decisions, never copied
  status.
- The milestone rule and the Hotfix type come from the owner and the wiki and are not yet in the copy in
  [management.md](management.md); the milestone rule is proposed for the wiki in #363.

## Pull request rules

- Each Feature or Hotfix has its own pull request or stack; Task and Bug PRs target their Feature or Hotfix branch and
  are squash-merged there. No Task or Bug PR goes straight into `main`.
- One PR changes one project. A PR may propose a change to any source of truth, if needed.
- Task and Bug PRs write `Closes #N`, but GitHub closes issues only on merges into main: after a Task or Bug PR merges
  into its Feature branch, close the issue with a comment naming the PR. The Feature PR writes `Closes #<feature>`.
- A PR is a draft (`gh pr create --draft`) until it is ready for review (`gh pr ready`): its Tasks and Bugs are merged,
  review findings are fixed and CI is green. A cloud session does both
  [through the bot's workflow](merging.md#opening-a-pr-from-a-cloud-session), never with its own access.
- Features of one Epic are stacked.
- Merging, stacks, Feature handoff, commit authorship and owner communication:
  [merging and working with the owner](merging.md).

## Wiki proposals

The wiki is for human-written text only: never push AI-written wiki changes, at most propose text for the owner to edit
and commit. Read the wiki first, then for each owner decision that changes or extends it and is not already stated
there, open a separate Feature `Wiki: <decision>` under the current Wiki Epic with labels `project/docs` and
`docs/wiki`. Adding it links a sub-issue and does not edit the Epic: agents never create or edit Epics. Give the
decision, the implementing issue, the wiki page and section, and the exact text to add or replace.
