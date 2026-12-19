# Management

- The [management workflow](management.md) describes how work flows from the Wiki through Epics, Features, Tasks and
  Bugs to review and release.
- The wiki is the source of truth: see the note at the top of [the workflow](management.md).
- Do not invent new process. A human changes the wiki first; then an agent syncs this copy in a task that links the wiki
  change.
- The wiki is human-written: read it freely, but never edit or push to it. Propose changes as comments on the relevant
  issue so a human can apply them.

## Issue rules

Follow [GitHub Issues in the workflow](management.md#github-issues) for every issue you open or change:

- Open it with its type (Epic, Feature, Task or Bug), a `project/<area>` label (plus a sub-label such as `platform/ci`
  or `process` where one fits) and the current open milestone. Never add them later.
- Keep [the hierarchy](management.md#epics): an Epic holds only Features; a Feature has an Epic parent and holds only
  Tasks and Bugs; a Task or Bug has a Feature parent. Link parents as sub-issues when you open the issue.
- A small fix outside any Feature, or after its Feature merged, is a Hotfix: it may sit under an Epic and its PR targets
  `main`. Never file it as a Task or Bug: those need a Feature parent and a PR into the Feature branch. Do not reopen
  the Feature branch for it.
- An Epic and its PRs cover one project. Split mixed work into one Feature per project under that project's Epic, with
  `blocked by` links for order. A doc belongs to the project it describes (`services/backend/README.md` is Backend), so
  a PR that edits a Web doc and a backend README is two PRs. Sub-issues of other issues are allowed.
- Epics: Editor #404, Data #322, Platform/CI #156, Core #388, Web #88, Wiki #86. The owner closes Epics.
- Set the milestone to the current open one (`gh api "repos/ivanov-gv/cg-map/milestones?state=open"`); never copy a
  milestone number from a document. Create with
  `gh api repos/ivanov-gv/cg-map/issues -f title=… -f type=… -f 'labels[]=…' -F milestone=<n>`.
- Issues hold scope, acceptance criteria, status and remaining work; split multi-PR work into sub-issues. Every PR links
  its issue (`Closes #N` or `Part of #N`). `docs/plans` holds only plan changes, reasons and decisions, never copied
  status.
- The milestone rule comes from the owner (2026-11-23) and is not yet in the wiki copy in
  [management.md](management.md); proposed for the wiki in #363.

## Pull request rules

- Each Feature has its own branch and pull request to its base branch; Task and Bug PRs target the Feature branch and
  are squash-merged there.
- Task and Bug PRs write `Closes #N`, but GitHub closes issues only on merges into main: after a Task or Bug PR merges
  into its Feature branch, close the issue with a comment naming the PR. The Feature PR writes `Closes #<feature>`.
- A Feature PR opens as a draft (`gh pr create --draft`). It is ready for review (`gh pr ready`) when its Tasks and Bugs
  are merged, review findings are fixed and CI is green.
- Merge a stack only with `gh stack merge <stack> --squash`, once every PR in it is ready for review and its CI gate
  passes. Never merge one member of a stack with `gh pr merge`.
- Keep one branch and one draft PR per Feature (or one stack for one Epic). The lead reviews and merges Task and Bug PRs
  into it. Mark it ready only when the whole Feature works, with a staging link and a short "what changed / where to
  look" note. The owner reviews visible outcomes on staging, not every Task PR: ask only for a ready Feature PR with new
  visible work, say what to inspect, and check earlier approvals first. If it is already reviewed and done, close it
  with evidence instead of asking again.
- Merging, stacks, commit authorship and owner communication: [merging and working with the owner](merging.md).
- Features of one Epic are stacked (each Feature branch based on the previous one) and linked with
  `gh stack link <bottom PR> ... <top PR>` so they merge together with `gh stack merge`.

## Wiki proposals

The wiki is for human-written text only: never push AI-written wiki changes, at most propose text for the owner to edit
and commit. Read the wiki first, then for each owner decision that changes or extends it and is not already stated
there, open a separate Feature `Wiki: <decision>` under Wiki Epic #86 with labels `project/docs` and `docs/wiki`. Give
the decision, the implementing issue, the wiki page and section, and the exact text to add or replace.
