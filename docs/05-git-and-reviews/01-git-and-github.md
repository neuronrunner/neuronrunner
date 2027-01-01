---
title: Diffs, Commits, PRs & CI
description: Review line-by-line diffs, manage branches, stashes, and Git worktrees, and open or review GitHub pull requests with CI checks.
keywords: git, diff, commit, branch, stash, worktree, pull request, pr, review, ci, checks, github
---

Every Neuron Runner workspace includes a full **Git** panel on top of your repository, plus a **Pull Requests** workflow integrated directly with chat.

> [!NOTE]
> Looking for server-side GitHub OAuth app setup (`GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`) or workspace GitHub permissions? See [GitHub Connection & Permissions](../07-integrations/01-github-integration.md).

## Reviewing changes in the Git panel

Open the **Git** tab in the workspace panel to inspect everything your agent touched:

- **Staged & unstaged diffs:** View modified, added, deleted, renamed, and untracked files with syntax-highlighted line-by-line diffs, or click **Open in editor** to jump straight to the file.
- **Stage, unstage & discard:** Stage all changes or individual files, unstage safely, or discard unwanted edits.
- **Commits & Commit Graph:** Write a commit message (or ask the agent to summarize one), commit, push, and inspect branch history visually in the commit graph.
- **Branches, Stashes & Worktrees:** Switch or create branches, stash work in progress, or isolate parallel agent tasks in separate **Git worktrees** so two chats never collide on the same working tree.

## Opening a pull request (permissions vs. your approval)

Before opening your first PR, keep these two steps distinct:

1. **Repository write permission:** Connect your GitHub account under [GitHub Connection & Permissions](../07-integrations/01-github-integration.md) so the workspace is allowed to push branches and create PRs on the target repository.
2. **Your explicit approval:** Even when GitHub is connected, review the final diff, run your tests in **Terminal**, and confirm the branch, base branch, title, and description before clicking **Create Pull Request** (or approving an agent request to open one).

## Reviewing PRs & following CI in chat

- Open **Pull Requests** from the sidebar or paste a GitHub PR link directly into chat to review changes inside the workspace.
- Inspect file diffs, leave review comments, follow **CI / GitHub Actions check statuses**, and merge directly when checks are green.
- You can also configure **PR Auto-Review** on connected repositories so Neuron Runner posts structured review feedback automatically on new pull requests.

## Expected result & common issues

**Expected result:** Every agent edit shows immediately in the **Git** tab; creating a PR pushes your branch, opens the pull request on GitHub, and displays live CI check status inside the workspace.

- **Push or PR creation fails with `403` / `Permission denied`:** Reconnect GitHub with write permission to that repository, or ensure your `GITHUB_TOKEN` secret has `repo` scope. See [GitHub Connection & Permissions](../07-integrations/01-github-integration.md).
- **Working tree has uncommitted changes when switching branches:** Use the **Stash** panel in the Git tab or open a dedicated **Worktree** for the second task so your edits stay untouched.
