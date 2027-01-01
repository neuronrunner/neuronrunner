---
title: GitHub Connection & Permissions
description: Connect GitHub for cloning private repos, opening PRs, and PR Auto-Review — plus server-admin OAuth app setup.
keywords: github, oauth, permissions, pat, github_token, auto-review, callback, client_id, self-host
---

Connecting GitHub unlocks one-click repository cloning, pushing branches, opening and reviewing pull requests, reading GitHub Issues, and optional **PR Auto-Review**.

## Connecting your GitHub account (users)

1. Open **Settings → Integrations** (or click **Connect GitHub** from the project creator or Pull Requests page).
2. Approve repository access in GitHub.
3. Once connected, you can pick any accessible repository when creating a project under [Projects & Setup Scripts](../04-workspace/01-environments.md) and manage PRs in [Diffs, Commits, PRs & CI](../05-git-and-reviews/01-git-and-github.md).

### Private repositories without OAuth (Personal Access Token)

If you prefer not to connect GitHub OAuth (for example on a minimal self-hosted install), add a GitHub Personal Access Token as a workspace or project secret named `GITHUB_TOKEN`. It is encrypted at rest and injected into the sandbox as an environment variable.

## Server administrator setup (self-hosted GitHub OAuth)

> [!NOTE]
> Hosted **Neuron Runner Cloud** already has GitHub OAuth configured. Follow this section only if you run your own self-hosted instance.

1. In GitHub, open **Settings → Developer settings → OAuth Apps → New OAuth App**.
2. Set the **Authorization callback URL** to your backend's GitHub callback URL (matching `GITHUB_REDIRECT_URI`, for example `https://api.example.com/auth/github/callback/`).
3. Add the credentials to `backend/.env` (or `/opt/neuronrunner/deploy/.env` on a VPS install) and restart the backend:

```bash
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
GITHUB_REDIRECT_URI=https://api.example.com/auth/github/callback/
```

The same OAuth app powers both **Sign in with GitHub** and workspace repository access.

## Expected result & common issues

**Expected result:** Your GitHub repositories appear in **Projects → +** and pushing/opening PRs works without prompting for a password.

- **Organization repository does not appear in the picker:** Check that your GitHub organization has approved OAuth / GitHub App access for Neuron Runner under the organization's **Third-party access** settings.
- **`redirect_uri_mismatch` on self-hosted sign-in:** Ensure `GITHUB_REDIRECT_URI` in `backend/.env` matches the exact callback URL registered in your GitHub OAuth App (including `https://` and trailing slash).
