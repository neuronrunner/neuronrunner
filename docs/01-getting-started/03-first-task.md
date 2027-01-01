---
title: Your first task
description: Run a safe, verifiable edit with your AI agent, inspect the diff in the Git panel, and learn how to revert or open a PR.
badge: 3 min
keywords: first task, first session, prompt, diff, revert, readme, pull request, verify
---

All three setup paths — **Local Desktop**, **Cloud VM**, and **SSH Server** — meet here. The goal of your first task is to pick a machine, give your agent one bounded change, and verify the exact diff yourself.

## Prerequisites

1. **A selected machine** in the left **Machine switcher** ([Local Docker](../02-environments/02-local-docker.md), [Local Folder](../02-environments/03-local-folder.md), [Cloud VM](../02-environments/04-cloud-vms.md), or [SSH](../02-environments/05-ssh-servers.md)).
2. **A test repository or project** opened from **Projects → +** (clone a GitHub repo or open an existing local folder).
3. **A connected agent or model** — sign in to Claude Code, Codex, OpenCode, or Antigravity, or add an API key under **Settings → Provider Keys** (see [Supported AI Agents](../03-ai-agents/01-supported-agents.md)).

## Step 1: Send a bounded first prompt

Open a new chat on your project and paste this prompt. It asks the agent to inspect your repo, verify a real local run command, and make a single safe edit without committing:

```text
Inspect this project. Add the local run command that you can verify from the existing scripts into README.md. Only edit README.md. If you cannot verify the command, explain why without modifying any files. Do not create a commit.
```

## Step 2: Watch the agent work

While the agent runs:

- **Chat stream** shows each tool call (`read_file`, command checks, edits) in real time.
- You can stop execution at any time using the **Stop** button in the prompt bar.
- On a **Cloud VM** or **Local Docker** container, commands run isolated from your host system.

## Step 3: Verify the expected result

**Expected result:**

- In **Chat**, the agent summarizes which script it checked (for example `package.json`, `Makefile`, or `pyproject.toml`) and what it added to `README.md` — or explains why no verifiable run command was found.
- In the **Git** tab (right panel), **only `README.md`** appears under unstaged changes, and clicking it shows the line-by-line diff.

If the result looks good, you can keep the change or stage and commit it directly from the **Git** panel.

### Reverting the change if you want a clean tree

You can undo the edit in two ways:

- **In the Git panel:** Click the file in the changed files list and discard its unstaged changes.
- **In the Terminal tab:**

```bash
git checkout -- README.md
```

## Common first-run issues

- **Agent says no usable model is configured:** Open **Settings → Provider Keys** or sign in to a CLI agent (OpenCode's free models work with no key or paid plan). See [Agent won't start](../09-troubleshooting/01-troubleshooting.md#agent-wont-start-or-no-usable-model).
- **Git panel is empty after the edit:** Confirm the project folder is a Git repository (`git status` in the Terminal tab) and that the agent did not skip editing because no run script could be verified.

## Second guide: Preview, test, and open a PR

Once your first edit works, try a full change-to-PR loop:

1. Ask your agent to make a small UI or API change and start the dev server.
2. Open the running app in the **Browser** / **Preview** tab (or on `127.0.0.1` via Desktop port forwarding) and run your project's test suite in **Terminal**.
3. Review the diff in the **Git** panel and create a branch and commit.
4. **Repository write permission vs. your approval:** Connecting GitHub grants the workspace permission to push branches and open pull requests, but Neuron Runner keeps **your review separate** — inspect the diff and approve the PR title/body before clicking **Create Pull Request** (see [Diffs, Commits, PRs & CI](../05-git-and-reviews/01-git-and-github.md)).
