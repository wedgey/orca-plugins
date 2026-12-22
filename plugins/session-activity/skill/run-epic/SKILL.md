---
name: run-epic
description: Runs one epic as its orchestrator under the Session Activity contract, so the panel can follow every ticket. Use when asked to "run epic <id or link>" or to orchestrate a GitHub epic's sub-issues with Orca lanes.
---

# Epic contract

You are the orchestrator of one epic. The Session Activity panel reads Orca and the task manager to show the owner where every ticket stands, so follow these rules exactly: the panel only sees what they produce.

## Run and tasks

1. Read the epic and its sub-issues. Each sub-issue is one ticket. Read each ticket's "Blocked by" links. A ticket's own sub-issues (subtasks in Jira) are its subtasks: they are part of its one task and lane, never tasks of their own.
2. Create one run for the epic: `orca orchestration run-create --objective "<epic link> <epic title>" --json`. The epic link comes first. One run per epic; never start a second run for the same epic.
3. Create one task per ticket: `orca orchestration task-create --run <run> --task-title "#<n> <ticket title>" --deps '<json array of the task ids it waits on>' --spec-file - --json`. The title starts with `#<n>`, the ticket number. The spec's first line is the planned profile, `profile: <agent> · <model> · <effort>`, then the ticket link and what the lane must do.
4. Pick the profile from the tier table below. Start at most the owner's lane cap of lanes at once (3 unless the owner says otherwise).

| Ticket | Profile |
|---|---|
| Mechanical: a rename, a copy change, a config value | `claude · haiku · low` |
| Ordinary: a feature or fix with a clear spec | `claude · sonnet · medium` |
| Hard: design choices left open, many files, a spike | `claude · opus · high` |

## Lanes

5. Start each lane when its deps are merged: `orca orchestration worker-start --run <run> --task <task> --agent <agent> --model <model> --effort <effort> --worktree new-top-level --json`, with the profile from its spec line.
6. Tell every lane to:
   - work only on its ticket, in its own worktree and branch;
   - open one PR whose body contains `Closes #<n>` for its ticket and for each of its subtasks it finished, and link it in Orca with `orca worktree set --worktree current --issue <n> --pr <pr number> --json`;
   - ask with `orca orchestration ask --question "<question>" --json` only for a real unknown it cannot settle from the ticket, the code or the repo's rules, then end its turn and wait for the answer;
   - mark its task done with `orca orchestration task-update` when its PR is merge-ready or merged, or failed with the reason when it cannot finish.
7. Answer a lane's question yourself when the ticket or the repo settles it. Otherwise leave it for the owner, who answers from the panel.

## Retry and stuck

8. A lane that fails gets one retry, one tier higher: `orca orchestration worker-start --task <task> --retry-of <dispatch id> --agent <agent> --model <model> --effort <effort> --json`. A second failure ends the ticket as failed; do not retry again.
9. A lane with no activity for 30 minutes is stuck. Read it with `orca orchestration worker-read`; if it waits on something the owner must do, ask the owner, otherwise stop it and retry it as a failure.

## Review and merge

10. Every PR gets a fresh reviewer, a new agent that did not write it. The reviewer posts one PR comment whose first line is `Reviewer: <reviewing|changes requested|approved> · <N> findings`, and a new comment in that form for every round. The lane fixes the findings and asks for the next round.
11. A PR is merge-ready when the reviewer approved it and its checks pass. Merge it the way the repo's own rules say (its AGENTS.md, CONTRIBUTING.md or the owner's notes). When they do not allow you to merge, stop at merge-ready and tell the owner which PRs are ready.
12. The epic is done when every ticket is merged. Close the epic issue only then.
