import asyncio
from decimal import Decimal
import uuid
from unittest.mock import AsyncMock, patch

from channels.testing import WebsocketCommunicator
from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from app.renderers import OrjsonRenderer
from chat.models import Conversation, ConversationProviderSession, Message, Request as ChatRequest
from chat.services.request_events import (
    clear_request_events,
    decrement_request_viewers,
    get_request_viewer_count,
    increment_request_viewers,
    read_request_events,
)
from sandbox.consumers import DesktopLinkConsumer

User = get_user_model()


class BackendPerfAndLocalSyncTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="local-sync@example.com",
            username="local_sync_user",
            password="password123",
        )
        self.other_user = User.objects.create_user(
            email="other-sync@example.com",
            username="other_sync_user",
            password="password123",
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_orjson_renderer_handles_decimal_uuid_and_datetime(self):
        renderer = OrjsonRenderer()
        raw = renderer.render({
            "id": uuid.uuid4(),
            "cost": Decimal("0.0125"),
            "ts": timezone.now(),
            "tags": {"a"},
        })
        self.assertIsInstance(raw, bytes)
        self.assertIn(b'"cost":0.0125', raw)

    def test_get_chat_optional_cursor_pagination(self):
        conv = Conversation.objects.create(user=self.user, title="Paginated Chat")
        m1 = Message.objects.create(conversation=conv, role="user", content="first")
        m2 = Message.objects.create(conversation=conv, role="assistant", content="second", parent=m1)
        m3 = Message.objects.create(conversation=conv, role="user", content="third", parent=m2)

        # Backward compatible full fetch without limit
        full_resp = self.client.get(f"/conversations/{conv.uuid}/")
        self.assertEqual(full_resp.status_code, 200)
        self.assertEqual(len(full_resp.data["conversation"]["messages"]), 3)
        self.assertNotIn("pagination", full_resp.data)

        # Paginated fetch: latest 2 messages
        page1 = self.client.get(f"/conversations/{conv.uuid}/?limit=2")
        self.assertEqual(page1.status_code, 200)
        msgs1 = page1.data["conversation"]["messages"]
        self.assertEqual([m["content"] for m in msgs1], ["second", "third"])
        self.assertTrue(page1.data["pagination"]["has_more"])
        cursor = page1.data["pagination"]["next_before"]
        self.assertEqual(cursor, str(m2.uuid))

        # Older page using cursor
        page2 = self.client.get(f"/conversations/{conv.uuid}/?limit=2&before={cursor}")
        self.assertEqual(page2.status_code, 200)
        msgs2 = page2.data["conversation"]["messages"]
        self.assertEqual([m["content"] for m in msgs2], ["first"])
        self.assertFalse(page2.data["pagination"]["has_more"])

        # Regression: an old failed request on m1 must NOT leak into page 1 or corrupt next_before
        ChatRequest.objects.create(
            user=self.user,
            conversation=conv,
            parent=m1,
            status="failed",
            error_message="Old failure",
        )
        page1_with_err = self.client.get(f"/conversations/{conv.uuid}/?limit=2")
        self.assertEqual(page1_with_err.status_code, 200)
        self.assertEqual([m["content"] for m in page1_with_err.data["conversation"]["messages"]], ["second", "third"])
        self.assertEqual(page1_with_err.data["pagination"]["next_before"], str(m2.uuid))

    def test_idempotent_conversation_sync_and_ownership_guard(self):
        conv_uuid = str(uuid.uuid4())
        user_msg_uuid = str(uuid.uuid4())
        asst_msg_uuid = str(uuid.uuid4())

        payload = {
            "conversation_uuid": conv_uuid,
            "title": "Local Refactor",
            "runtime_name": "local:nr-local-dev",
            "messages": [
                {"uuid": user_msg_uuid, "role": "user", "content": "Refactor auth module"},
                {
                    "uuid": asst_msg_uuid,
                    "role": "assistant",
                    "parent_uuid": user_msg_uuid,
                    "content": "Done refactoring.",
                    "thinking": "Checked files first",
                    "tool_calls": [{"id": "t1", "name": "shell_exec", "status": "completed"}],
                    "file_diff": {"files": ["auth.ts"], "summary": "+12 -4"},
                },
            ],
            "provider_session": {
                "provider": "anthropic_sub",
                "external_session_id": "claude-sess-123",
                "cwd": "/workspace/app",
                "cli_binary": "claude",
            },
        }

        resp1 = self.client.post("/conversations/sync/", payload, format="json")
        self.assertEqual(resp1.status_code, 200)
        self.assertTrue(resp1.data["created"])
        self.assertEqual(resp1.data["synced_count"], 2)

        # Retry the exact same sync payload — must be idempotent (no duplicate messages)
        resp2 = self.client.post("/conversations/sync/", payload, format="json")
        self.assertEqual(resp2.status_code, 200)
        self.assertFalse(resp2.data["created"])
        self.assertEqual(Message.objects.filter(conversation__uuid=conv_uuid).count(), 2)

        sess = ConversationProviderSession.objects.get(conversation__uuid=conv_uuid, provider="anthropic_sub")
        self.assertEqual(sess.external_session_id, "claude-sess-123")

        # Another user cannot overwrite/hijack this conversation UUID
        other_client = APIClient()
        other_client.force_authenticate(user=self.other_user)
        hijack = other_client.post("/conversations/sync/", payload, format="json")
        self.assertEqual(hijack.status_code, 403)

    def test_live_local_run_start_delta_finish_and_remote_cancel(self):
        conv_uuid = str(uuid.uuid4())
        req_uuid = str(uuid.uuid4())
        user_msg_uuid = str(uuid.uuid4())
        asst_msg_uuid = str(uuid.uuid4())
        try:
            start_resp = self.client.post(
                "/conversations/sync/start/",
                {
                    "conversation_uuid": conv_uuid,
                    "request_uuid": req_uuid,
                    "user_message_uuid": user_msg_uuid,
                    "content": "Run unit tests locally",
                    "runtime_name": "local:folder",
                    "provider": "anthropic_sub",
                },
                format="json",
            )
            self.assertEqual(start_resp.status_code, 200)
            self.assertEqual(start_resp.data["viewers"], 0)
            self.assertFalse(start_resp.data["canceled"])

            # Simulate another device attaching to watch live
            self.assertEqual(increment_request_viewers(req_uuid), 1)
            self.assertEqual(get_request_viewer_count(req_uuid), 1)

            delta_resp = self.client.post(
                "/conversations/sync/delta/",
                {
                    "request_uuid": req_uuid,
                    "content": "Running pytest...",
                    "content_delta": "Running pytest...",
                    "thinking": "Checking test runner",
                },
                format="json",
            )
            self.assertEqual(delta_resp.status_code, 200)
            self.assertEqual(delta_resp.data["viewers"], 1)
            self.assertFalse(delta_resp.data["canceled"])

            events, has_gap, latest_seq = read_request_events(req_uuid, after_seq=0)
            self.assertFalse(has_gap)
            self.assertGreaterEqual(latest_seq, 2)
            self.assertTrue(any(ev["type"] == "delta" and ev["data"].get("content") == "Running pytest..." for ev in events))

            # Finish run
            finish_resp = self.client.post(
                "/conversations/sync/finish/",
                {
                    "request_uuid": req_uuid,
                    "assistant_message_uuid": asst_msg_uuid,
                    "status": "completed",
                    "content": "All 42 tests passed.",
                },
                format="json",
            )
            self.assertEqual(finish_resp.status_code, 200)
            self.assertEqual(finish_resp.data["request"]["status"], "completed")
            self.assertEqual(finish_resp.data["assistant_message_uuid"], asst_msg_uuid)
            self.assertTrue(Message.objects.filter(uuid=asst_msg_uuid, content="All 42 tests passed.").exists())

            # Decrement viewer count back to 0
            self.assertEqual(decrement_request_viewers(req_uuid), 0)
        finally:
            clear_request_events(req_uuid)

    def test_native_title_replaces_only_the_first_provisional_title(self):
        for manual in (False, True):
            conv_id, req_id = str(uuid.uuid4()), str(uuid.uuid4())
            start = self.client.post("/conversations/sync/start/", {
                "conversation_uuid": conv_id, "request_uuid": req_id, "content": "test prompt",
            }, format="json")
            self.assertEqual(start.status_code, 200)
            conv = Conversation.objects.get(uuid=conv_id)
            if manual:
                Conversation.objects.filter(pk=conv.pk).update(title="My name")
            payload = {"request_uuid": req_id, "status": "completed", "content": "done",
                       "assistant_message_uuid": str(uuid.uuid4()), "provisional_title": "test prompt",
                       "title": "Native title"}
            for attempt in range(2):
                response = self.client.post("/conversations/sync/finish/", payload, format="json")
                self.assertEqual(response.status_code, 200)
                conv.refresh_from_db()
                self.assertEqual(conv.title, "My name" if manual else "Native title")
                payload["title"] = "Replay"
            clear_request_events(req_id)

    def test_remote_cancel_signals_local_run_delta(self):
        conv_uuid = str(uuid.uuid4())
        req_uuid = str(uuid.uuid4())
        try:
            self.client.post(
                "/conversations/sync/start/",
                {
                    "conversation_uuid": conv_uuid,
                    "request_uuid": req_uuid,
                    "content": "Long local task",
                },
                format="json",
            )
            cancel_resp = self.client.post(f"/requests/{req_uuid}/cancel/", {}, format="json")
            self.assertEqual(cancel_resp.status_code, 200)

            delta_resp = self.client.post(
                "/conversations/sync/delta/",
                {"request_uuid": req_uuid, "content": "still going"},
                format="json",
            )
            self.assertEqual(delta_resp.status_code, 200)
            self.assertTrue(delta_resp.data["canceled"])

            # Race guard: a late finish(status="completed") must NOT overwrite remote cancellation
            finish_resp = self.client.post(
                "/conversations/sync/finish/",
                {"request_uuid": req_uuid, "status": "completed", "content": "late text"},
                format="json",
            )
            self.assertEqual(finish_resp.status_code, 200)
            self.assertEqual(finish_resp.data["request"]["status"], "canceled")
        finally:
            clear_request_events(req_uuid)

    def test_desktop_link_consumer_auth_and_ping(self):
        user = self.user

        async def _run():
            with patch("sandbox.consumers._get_user_from_token", new=AsyncMock(return_value=user)):
                comm = WebsocketCommunicator(DesktopLinkConsumer.as_asgi(), "/ws/desktop-link/")
                connected, _ = await comm.connect()
                self.assertTrue(connected)
                await comm.send_json_to({"type": "auth", "token": "valid-jwt"})
                ready = await comm.receive_json_from()
                self.assertEqual(ready["type"], "ready")
                self.assertEqual(ready["user_uuid"], str(user.uuid))

                await comm.send_json_to({"type": "ping"})
                pong = await comm.receive_json_from()
                self.assertEqual(pong["type"], "pong")
                await comm.disconnect()

        asyncio.run(_run())

    def test_local_environment_creation_and_sync_linking(self):
        from sandbox.models import Sandbox

        # Reject invalid root or traversal local paths
        bad_root = self.client.post(
            "/sandbox/sandbox-tools/list/",
            {"action": "create", "runtime_kind": "local", "filesystem_path": "/"},
            format="json",
        )
        self.assertEqual(bad_root.status_code, 400)

        bad_trav = self.client.post(
            "/sandbox/sandbox-tools/list/",
            {"action": "create", "runtime_kind": "local", "filesystem_path": "/Users/dev/../etc"},
            format="json",
        )
        self.assertEqual(bad_trav.status_code, 400)

        # Create a real Local Environment with a non-/workspace host path (no VM wake)
        created = self.client.post(
            "/sandbox/sandbox-tools/list/",
            {
                "action": "create",
                "runtime_kind": "local",
                "filesystem_path": "/Users/dev/my-local-app",
                "display_name": "my-local-app",
            },
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["runtime_kind"], "local")
        self.assertEqual(created.data["filesystem_path"], "/Users/dev/my-local-app")
        env_uuid = created.data["uuid"]

        # Re-selecting the same folder is idempotent
        again = self.client.post(
            "/sandbox/sandbox-tools/list/",
            {
                "action": "create",
                "runtime_kind": "local",
                "filesystem_path": "/Users/dev/my-local-app/",
            },
            format="json",
        )
        self.assertEqual(again.status_code, 200)
        self.assertEqual(again.data["uuid"], env_uuid)

        # Local run start with sandbox_uuid links conversation to the Local Environment
        conv_a = str(uuid.uuid4())
        req_a = str(uuid.uuid4())
        try:
            start_resp = self.client.post(
                "/conversations/sync/start/",
                {
                    "conversation_uuid": conv_a,
                    "request_uuid": req_a,
                    "sandbox_uuid": env_uuid,
                    "content": "Fix local bug",
                },
                format="json",
            )
            self.assertEqual(start_resp.status_code, 200, start_resp.data)
        finally:
            clear_request_events(req_a)

        # Offline conversation sync matched by cwd also links to the Local Environment
        conv_b = str(uuid.uuid4())
        sync_resp = self.client.post(
            "/conversations/sync/",
            {
                "conversation_uuid": conv_b,
                "title": "Offline local chat",
                "cwd": "/Users/dev/my-local-app",
                "messages": [{"role": "user", "content": "Offline prompt"}],
            },
            format="json",
        )
        self.assertEqual(sync_resp.status_code, 200, sync_resp.data)

        env_obj = Sandbox.objects.get(pk=env_uuid)
        linked = {str(cid) for cid in env_obj.conversations.values_list("uuid", flat=True)}
        self.assertIn(conv_a, linked)
        self.assertIn(conv_b, linked)

        # Cloud-runtime-only endpoints must reject local projects with 400 without waking any VM
        for endpoint in (
            f"/sandbox/sandboxes/{env_uuid}/run-setup/",
            f"/sandbox/sandboxes/{env_uuid}/clear-deps-cache/",
            f"/sandbox/sandboxes/{env_uuid}/terminal-ticket/",
            f"/sandbox/sandboxes/{env_uuid}/start/",
        ):
            resp = self.client.post(endpoint, {}, format="json")
            self.assertEqual(resp.status_code, 400, f"{endpoint} -> {resp.status_code}: {resp.data}")

        files_resp = self.client.get(f"/sandbox/sandboxes/{env_uuid}/files/")
        self.assertEqual(files_resp.status_code, 400)

        wt_resp = self.client.get(f"/sandbox/sandboxes/{env_uuid}/git/worktrees/")
        self.assertEqual(wt_resp.status_code, 400)

    def test_local_run_start_issues_mcp_token_recall_and_respects_opt_out(self):
        from chat.models import Memory
        from chat.services.byos_mcp_bridge import verify_byos_mcp_token

        Memory.objects.create(user=self.user, content="User prefers PostgreSQL 16 and concise Turkish responses")
        conv_uuid = str(uuid.uuid4())
        req_uuid = str(uuid.uuid4())
        try:
            start_resp = self.client.post(
                "/conversations/sync/start/",
                {
                    "conversation_uuid": conv_uuid,
                    "request_uuid": req_uuid,
                    "content": "PostgreSQL concise Turkish",
                },
                format="json",
            )
            self.assertEqual(start_resp.status_code, 200)
            token = start_resp.data.get("mcp_bridge_token")
            self.assertTrue(token)
            claims = verify_byos_mcp_token(token)
            self.assertIsNotNone(claims)
            self.assertEqual(claims["c"], conv_uuid)
            self.assertTrue(start_resp.data["memory_allowed"])
            self.assertIn("memory_add", start_resp.data["mcp_instructions"])
            self.assertIn("<saved_context>", start_resp.data["saved_context"])
            self.assertIn("PostgreSQL 16", start_resp.data["saved_context"])

            # Token must be accepted by /tools/byos-mcp/
            bridge_resp = self.client.post(
                "/tools/byos-mcp/",
                {"action": "list"},
                format="json",
                HTTP_AUTHORIZATION=f"Bearer {token}",
            )
            self.assertEqual(bridge_resp.status_code, 200)
            tool_names = {t["name"] for t in bridge_resp.json()["tools"]}
            self.assertIn("memory_add", tool_names)

            # Opt-out hides personal memories from start response
            self.user.memory_enabled = False
            self.user.save(update_fields=["memory_enabled"])
            opt_out_resp = self.client.post(
                "/conversations/sync/start/",
                {
                    "conversation_uuid": conv_uuid,
                    "request_uuid": str(uuid.uuid4()),
                    "content": "PostgreSQL 16 query tuning",
                },
                format="json",
            )
            self.assertEqual(opt_out_resp.status_code, 200)
            self.assertFalse(opt_out_resp.data["memory_allowed"])
            self.assertNotIn("memory_add", opt_out_resp.data["mcp_instructions"])
            self.assertNotIn("PostgreSQL 16", opt_out_resp.data["saved_context"])
        finally:
            clear_request_events(req_uuid)

    def test_local_sync_triggers_memory_extraction_once_per_completed_turn(self):
        from decimal import Decimal
        from model.models import Model
        from sandbox.models import Workspace, WorkspaceMembership
        from sandbox.tests.byok_helpers import add_workspace_key

        ws = Workspace.objects.create(owner=self.user, name="Personal WS", slug="personal-mem-ws")
        WorkspaceMembership.objects.create(workspace=ws, user=self.user, role="owner")
        add_workspace_key(ws, "openrouter", "sk-or-local-sync-key", user=self.user)
        Model.objects.create(
            name="cheap-or-local-sync",
            display_name="Cheap OR",
            model_type="text",
            source=Model.SOURCE_EXTERNAL,
            status=Model.STATUS_ACTIVE,
            is_external=True,
            is_public=True,
            provider_name="openrouter",
            external_url="https://openrouter.ai/api/v1",
            external_model_id="openai/gpt-4o-mini",
            input_price=Decimal("0.15"),
            output_price=Decimal("0.60"),
            author=self.user,
        )

        conv_uuid = str(uuid.uuid4())
        req_uuid = str(uuid.uuid4())
        user_msg_uuid = str(uuid.uuid4())
        try:
            with patch("chat.views.local_sync._schedule_local_memory_extraction") as mock_extract:
                self.client.post(
                    "/conversations/sync/start/",
                    {
                        "conversation_uuid": conv_uuid,
                        "request_uuid": req_uuid,
                        "user_message_uuid": user_msg_uuid,
                        "content": "Remember I use uv for Python",
                    },
                    format="json",
                    HTTP_X_WORKSPACE_ID=str(ws.pk),
                )
                self.assertEqual(mock_extract.call_count, 0)
                # First finish triggers extraction
                finish1 = self.client.post(
                    "/conversations/sync/finish/",
                    {"request_uuid": req_uuid, "status": "completed", "content": "Noted."},
                    format="json",
                )
                self.assertEqual(finish1.status_code, 200)
                self.assertEqual(mock_extract.call_count, 1)
                # Retried idempotent finish does NOT double-extract
                finish2 = self.client.post(
                    "/conversations/sync/finish/",
                    {"request_uuid": req_uuid, "status": "completed", "content": "Noted."},
                    format="json",
                )
                self.assertEqual(finish2.status_code, 200)
                self.assertEqual(mock_extract.call_count, 1)

                # Offline sync creates new user msg -> triggers once; duplicate retry does NOT
                offline_conv = str(uuid.uuid4())
                offline_msg = str(uuid.uuid4())
                payload = {
                    "conversation_uuid": offline_conv,
                    "messages": [{"uuid": offline_msg, "role": "user", "content": "I prefer ruff over flake8"}],
                }
                self.client.post("/conversations/sync/", payload, format="json", HTTP_X_WORKSPACE_ID=str(ws.pk))
                self.assertEqual(mock_extract.call_count, 2)
                self.client.post("/conversations/sync/", payload, format="json", HTTP_X_WORKSPACE_ID=str(ws.pk))
                self.assertEqual(mock_extract.call_count, 2)
        finally:
            clear_request_events(req_uuid)

    def test_sync_local_run_finish_locks_only_self_for_postgres_nullable_fks(self):
        """PostgreSQL rejects FOR UPDATE across nullable LEFT OUTER JOINs (conversation, parent)."""
        from chat.models import Request as RequestModel

        conv_uuid = str(uuid.uuid4())
        req_uuid = str(uuid.uuid4())
        seen_of_args: list[tuple] = []
        orig_select_for_update = RequestModel.objects.select_for_update

        def spy_select_for_update(*args, **kwargs):
            seen_of_args.append(tuple(kwargs.get("of") or ()))
            return orig_select_for_update(*args, **kwargs)

        try:
            self.client.post(
                "/conversations/sync/start/",
                {
                    "conversation_uuid": conv_uuid,
                    "request_uuid": req_uuid,
                    "content": "merhaba",
                },
                format="json",
            )
            with patch.object(RequestModel.objects, "select_for_update", side_effect=spy_select_for_update):
                resp = self.client.post(
                    "/conversations/sync/finish/",
                    {
                        "request_uuid": req_uuid,
                        "status": "completed",
                        "content": "Merhaba! Size nasıl yardımcı olabilirim?",
                    },
                    format="json",
                )
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(seen_of_args, [("self",)])
        finally:
            clear_request_events(req_uuid)

