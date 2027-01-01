---
title: Watch & Control from Anywhere
description: Monitor and cancel local or cloud agents from your phone or browser, understand Live Cloud Sync, and see what happens when connections drop.
keywords: mobile, phone, sync, cloud sync, offline, outbox, sleep, disconnect, remote cancel, watch
---

Neuron Runner keeps your chats, diffs, and agent progress synchronized across Desktop, web, and mobile browsers so you can start a task at your desk and check on it from your phone.

## What you can do from your phone by environment

| Environment | Watch live stream on phone? | Cancel / steer from phone? | Start a new task when laptop is closed? |
| --- | --- | --- | --- |
| **Cloud VM** | Yes (direct web access) | Yes | Yes — runs 100% in the cloud |
| **Local Docker** (via Desktop) | Yes while laptop is awake & online | Yes (remote cancel & follow-up via Live Sync) | No — requires laptop awake with Desktop running |
| **Local Folder** (via Desktop) | Yes while laptop is awake & online | Yes (remote cancel & follow-up via Live Sync) | No — requires laptop awake with Desktop running |
| **SSH Server** (via Desktop) | Synced history visible; active tunnel requires Desktop online | Depends on active Desktop relay | Remote server stays up, but starting new SSH-tunneled sessions requires Desktop online |

## How Desktop Live Cloud Sync works

When you sign in to **Neuron Runner Desktop** with your account:

- **On-demand live streaming:** Opening a running local conversation from your phone or another browser streams the agent's output, tool calls, and diffs live through Cloud Sync.
- **Remote cancel:** If a local agent is going in the wrong direction while you are away from your keyboard, tap **Stop** from your phone to cancel the run on your desktop.
- **Offline-resilient outbox:** If your Wi-Fi briefly drops on your laptop, Desktop queues chat updates, memories, and Git metadata locally and flushes them automatically once you reconnect.

## What happens when your laptop sleeps or disconnects

- **Cloud VM:** Nothing interrupts the agent. Your Cloud VM continues running until the task completes, then auto-sleeps after the idle timeout (default ~90 seconds) with all files saved on disk.
- **Local Docker / Local Folder:** macOS, Windows, and Linux suspend local processes when the laptop sleeps, so the local agent pauses. When you open your laptop, Desktop reconnects automatically and syncs state back to the cloud.
- **Mobile browser disconnect:** Closing the tab on your phone never stops a running agent (neither Cloud VM nor Local Desktop). Reopen the conversation anytime to resume watching.

## Expected result & common issues

**Expected result:** Starting a task in Desktop and opening `neuronrunner.com` on your phone (signed into the same account & workspace) shows the active chat and live tool progress within a few seconds.

- **Local conversation does not appear on your phone:** Check that Desktop is signed into the **same account and workspace** and that Cloud Sync shows connected in Desktop Control Center.
- **Live updates stopped after closing laptop lid:** Local Docker / Local Folder tasks pause when the host sleeps. For tasks that must keep running after you close your laptop, run them on a [Cloud VM](../02-environments/04-cloud-vms.md).
