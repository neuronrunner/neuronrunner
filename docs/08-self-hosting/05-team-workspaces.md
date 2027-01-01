---
title: Team Workspaces & Users
description: Share a sandbox, secrets, and provider keys with your team, manage roles, and invite or create user accounts.
keywords: team, workspace, roles, owner, admin, member, invite, adduser, secrets, smtp
---

A workspace is the unit of sharing in Neuron Runner. Its members share the workspace's machines, files, secrets, and provider keys.

## Roles

| Role | Can do |
| --- | --- |
| `owner` | Everything, including deleting the workspace and changing owners. |
| `admin` | Invite and remove members, manage provider keys, custom models, and secrets. |
| `member` | Use the workspace: chat, files, terminal, Git, and previews. |

## Inviting people

Admins invite teammates by email. Invitations need a working email backend (see [Configuration](./03-configuration.md#authentication-and-email)); with the default console backend, emails are printed in the backend logs instead of being sent.

On a server set up with the [VPS installer](./02-vps-install.md#add-people), run `sudo neuronrunner smtp` to configure outgoing mail, or create accounts directly with `sudo neuronrunner adduser teammate@example.com` when you have no mail server.

## Secrets

Workspace secrets are encrypted environment variables that are injected into the sandbox. Add them one by one, or paste a whole `.env` file to import them in bulk. Values are not shown again after saving. For repo-specific overrides, see [Projects & Setup Scripts](../04-workspace/01-environments.md).

## Self-hosted limits

The self-hosted edition has no plan limits: unlimited members and sandboxes per workspace. The only limits are your server's resources.
