---
title: Local Folder
description: Run AI agents directly against an existing folder on your computer with zero Docker overhead and instant access to host tools.
badge: $0/hr
keywords: local folder, bwrap, bubblewrap, host, xcode, metal, native, desktop
---

Local Folder mode lets **Neuron Runner Desktop** open any existing directory on your computer and run agents against it without building or starting a Docker container.

## When to use Local Folder

- You want immediate access to host-only toolchains such as **Xcode**, **Apple Silicon Metal**, local **Postgres/Redis**, or hardware peripherals.
- Docker is not installed on your machine.
- You already have a checked-out repo with heavy local build caches and want the agent to work in place.

## Opening a Local Folder

1. In **Neuron Runner Desktop**, select **This Computer** in the **Machine switcher**.
2. Click **Projects → +** and choose **Open existing folder** (or create/clone into a host path).
3. Pick the folder you want the agent to work in. The **Files**, **Terminal**, and **Git** panels immediately reflect that directory.

## Sandbox and permissions

- **Linux:** When `bwrap` (bubblewrap) is installed, Neuron Runner restricts filesystem write access to the selected project folder while keeping read access to host toolchains.
- **macOS & Windows:** Commands execute with your current OS user's permissions inside the chosen folder. Always review diffs in the **Git** panel before committing or pushing.

> [!IMPORTANT]
> Because Local Folder edits files directly on your host disk, make sure your folder is tracked by Git before asking an agent to make large refactors.

## Limitations compared to Docker / Cloud VM

- **No managed noVNC desktop:** You use your computer's own browser and windows instead of an embedded remote desktop.
- **Linked Git worktrees:** If you open a linked Git worktree folder, copying the project to another machine is disabled — open the main repository checkout first when transferring.
- **Laptop sleep:** Like Local Docker, local agent execution pauses if your computer goes to sleep.

## Expected result & common issues

**Expected result:** Your host folder opens in the **Files** tree, `git status` appears in the **Git** tab, and edits made by the agent are immediately visible in your local IDE as well.

- **Folder picker fails or permission denied (macOS):** Grant **Neuron Runner Desktop** access to the target directory under **System Settings → Privacy & Security → Files and Folders**.
- **Agent cannot find `node`, `python`, or `git`:** Verify the tool is on your login shell `PATH` (`which node` / `where.exe node`) and restart Desktop after updating your shell profile.
