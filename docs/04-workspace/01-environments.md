---
title: Projects & Setup Scripts
description: Connect repositories, configure setup and maintenance scripts, manage project-scoped encrypted secrets, and cache dependencies.
keywords: projects, environments, setup script, maintenance script, secrets, env, dependency cache, monorepo, worktree
---

**Projects** (also referred to as environments) connect your Git repositories to repeatable setups — complete with setup and maintenance scripts, scoped encrypted secrets, and custom agent instructions.

## Creating a project

You can create **unlimited projects** per workspace from the sidebar (**Projects → +**) or from the chat bar selector:

1. **GitHub Repo (recommended):** Pick a connected GitHub repository (or paste a URL / `owner/repo`) and choose the default branch. The project is saved immediately — the repository is cloned when you start your first task or click **Run setup**.
2. **New Folder / Existing Folder:** Create a blank Git-initialized folder inside `/workspace` or attach an existing repository folder (and in Desktop, open any host folder directly).

Optionally expand **Setup scripts, secrets & instructions** to configure:

- **Stack presets:** One-click defaults for `Node / npm`, `pnpm`, `Python / uv`, `Go`, and `Rust`.
- **Setup script:** Runs automatically on a fresh start or whenever your lockfiles change (for example `npm ci`, `uv sync`).
- **Maintenance script:** Runs automatically when a conversation opens an isolated Git branch worktree.
- **Working subdirectory:** Optional monorepo subpath (for example `apps/web`).
- **Project secrets (`.env`):** Encrypted at rest and injected into agent runs for this project only. Keys with the same name override workspace-level secrets.
- **Agent instructions:** Repo-specific conventions, test commands, or notes included in agent context.

## Saving work & dependency caching

- **In-progress work:** Uncommitted changes, untracked source files, and unpushed commits are preserved automatically between sessions.
- **Dependency caching:** Installed dependencies (such as `node_modules` or Python virtual environments) are cached per lockfile so future sessions start faster. Unused caches expire automatically after 7 days, or you can clear a project's cache anytime from **Project Settings → Scripts & Cache → Clear cache**.

> [!TIP]
> Keep Git as your source of truth and push branches regularly. Avoid keeping very large datasets, media files, or model weights inside your working folder — store them in external storage (such as S3, R2, or Hugging Face) and list their local paths in `.gitignore`.

## Copying a project to another machine

In Desktop, open a project's menu and select **Copy project to machine** to copy saved files and Git history between **This Computer**, **Local Docker**, and a **Cloud VM**. For security, local `.env` files, dependency caches, Git hooks, and chat history are not transferred.

## Project settings

Click the settings icon next to any project to manage:

- **General:** Name, description, repository URL, default branch, working subdirectory, and agent instructions.
- **Scripts & Cache:** Setup/maintenance scripts, current status (`Idle` / `Running` / `Ready` / `Failed`), last setup log, **Run setup**, and **Clear cache**.
- **Secrets:** Project-scoped encrypted secrets (single key or `.env` bulk paste) plus a read-only view of inherited workspace secrets showing which keys are overridden.
