import json
from datetime import datetime, timezone
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from sandbox.models import Workspace, WorkspaceMembership
from sandbox.services.byos_usage import (
    fetch_vm_byos_usage,
    parse_antigravity_usage_output,
    parse_claude_usage_payload,
    parse_codex_rate_limits,
)

User = get_user_model()


class ByosUsageParserTests(TestCase):
    def test_parse_antigravity_json_and_tsv(self):
        payload = json.dumps(
            {
                "command": {
                    "name": "usage",
                    "data": {
                        "groups": [
                            {
                                "name": "Gemini Models",
                                "description": "Models within this group: Gemini Neon, Orchestrator (Carbon)",
                                "buckets": [
                                    {
                                        "id": "gemini-weekly",
                                        "name": "Weekly Limit Remaining",
                                        "window": "weekly",
                                        "remaining_fraction": 0.073,
                                        "reset_time": "2027-01-03T17:35:41Z",
                                    },
                                    {
                                        "id": "gemini-5h",
                                        "name": "Five Hour Limit Remaining",
                                        "window": "5h",
                                        "remaining_fraction": 0.951,
                                        "reset_time": "2027-01-01T16:35:50Z",
                                    },
                                ],
                            }
                        ]
                    },
                }
            }
        )
        groups = parse_antigravity_usage_output(payload)
        self.assertEqual(len(groups), 1)
        self.assertEqual(groups[0]["name"], "Gemini Models")
        self.assertEqual(groups[0]["buckets"][0]["label"], "5h")
        self.assertEqual(groups[0]["buckets"][0]["remainingPercent"], 95)
        self.assertEqual(groups[0]["buckets"][1]["label"], "Weekly")
        self.assertEqual(groups[0]["buckets"][1]["remainingPercent"], 7)

        tsv = "Gemini Models\tFive Hour Limit Remaining\t88%\t2027-01-01T16:35:50Z"
        tsv_groups = parse_antigravity_usage_output(tsv)
        self.assertEqual(len(tsv_groups), 1)
        self.assertEqual(tsv_groups[0]["buckets"][0]["remainingPercent"], 88)

    def test_parse_codex_rate_limits_and_expired_reset(self):
        now_ts = datetime(2027, 1, 1, 12, 0, tzinfo=timezone.utc).timestamp()
        future_ts = int(datetime(2027, 1, 1, 15, 0, tzinfo=timezone.utc).timestamp())
        past_ts = int(datetime(2026, 12, 30, 12, 0, tzinfo=timezone.utc).timestamp())

        groups, plan = parse_codex_rate_limits(
            {
                "plan_type": "plus",
                "primary": {"used_percent": 82.0, "window_minutes": 300, "resets_at": future_ts},
                "secondary": {"used_percent": 28.0, "window_minutes": 10080, "resets_at": past_ts},
            },
            now_ts=now_ts,
        )
        self.assertEqual(plan, "Plus")
        self.assertEqual(groups[0]["buckets"][0]["remainingPercent"], 18)
        self.assertEqual(groups[0]["buckets"][1]["remainingPercent"], 100)
        self.assertIsNone(groups[0]["buckets"][1]["resetAt"])

    def test_parse_claude_usage_payload(self):
        now_ts = datetime(2027, 1, 1, 12, 0, tzinfo=timezone.utc).timestamp()
        groups = parse_claude_usage_payload(
            {
                "five_hour": {"utilization": 25.0, "resets_at": "2027-01-01T16:00:00Z"},
                "seven_day": {"utilization": 60.0, "resets_at": "2027-01-06T00:00:00Z"},
            },
            now_ts=now_ts,
        )
        self.assertEqual(groups[0]["name"], "Claude Code")
        self.assertEqual(groups[0]["buckets"][0]["remainingPercent"], 75)
        self.assertEqual(groups[0]["buckets"][1]["remainingPercent"], 40)

    def test_fetch_vm_byos_usage_handles_no_running_vm(self):
        res = fetch_vm_byos_usage("antigravity_sub", runtime=None, workspace_id="")
        self.assertFalse(res["ok"])
        self.assertEqual(res["source"], "no_running_vm")


class WorkspaceProviderUsageViewTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            username="quotadev",
            email="quotadev@example.com",
            password="test-password-123",
        )
        self.workspace = Workspace.objects.create(name="Quota WS", owner=self.user)
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.user, role="owner")
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_usage_endpoint_returns_live_antigravity_quota(self):
        sample_json = json.dumps(
            {
                "command": {
                    "data": {
                        "groups": [
                            {
                                "name": "Gemini Models",
                                "buckets": [
                                    {"id": "g-5h", "window": "5h", "remaining_fraction": 0.9},
                                    {"id": "g-w", "window": "weekly", "remaining_fraction": 0.4},
                                ],
                            }
                        ]
                    }
                }
            }
        )
        class FakeRuntime:
            def __init__(self):
                self.closed = False

            def close(self):
                self.closed = True

        fake_runtime = FakeRuntime()
        with (
            patch(
                "sandbox.provider_key_views._get_existing_live_vm_runtime",
                return_value=(fake_runtime, True, "vm-1"),
            ),
            patch("sandbox.services.byos_usage._read_vm_command_output", return_value=(sample_json, 0)),
        ):
            res = self.client.get(
                f"/sandbox/workspaces/{self.workspace.pk}/provider-keys/usage/",
                {"provider": "antigravity_sub", "refresh": "1"},
            )
        self.assertEqual(res.status_code, 200)
        self.assertTrue(fake_runtime.closed, "Owned runtime handle must be closed after usage probe")
        body = res.json()
        self.assertTrue(body["ok"])
        self.assertEqual(body["groups"][0]["buckets"][0]["remainingPercent"], 90)
        self.assertEqual(body["groups"][0]["buckets"][1]["remainingPercent"], 40)

    def test_suspended_remote_vm_is_never_woken_for_usage_probe(self):
        from core.extensions import registry as ext_registry
        from sandbox.models import Sandbox
        from sandbox.provider_key_views import _get_existing_live_vm_runtime

        Sandbox.objects.create(
            workspace=self.workspace,
            user=self.user,
            sandbox_object_id="sprite-suspended-1",
        )
        with (
            patch.object(ext_registry.runtime, "is_runtime_active", return_value=False),
            patch("sandbox.services.runtime_provider.connect_runtime") as mock_connect,
        ):
            rt, owned, _scope = _get_existing_live_vm_runtime(self.workspace)
        self.assertIsNone(rt)
        self.assertFalse(owned)
        mock_connect.assert_not_called()

    def test_usage_endpoint_rejects_invalid_provider(self):
        res = self.client.get(
            f"/sandbox/workspaces/{self.workspace.pk}/provider-keys/usage/",
            {"provider": "unknown_provider"},
        )
        self.assertEqual(res.status_code, 400)
