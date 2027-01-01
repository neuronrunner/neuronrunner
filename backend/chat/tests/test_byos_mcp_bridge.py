"""Tests for the signed BYOS MCP bridge exposing NeuronRunner tools to Claude Code, Codex, and Gemini/Agy."""
from __future__ import annotations

import json

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.urls import reverse

from chat.models import Conversation
from chat.services.byos_mcp_bridge import (
    BYOS_MCP_SERVER_SCRIPT,
    issue_byos_mcp_token,
    verify_byos_mcp_token,
)
from chat.services.byos_runner import _normalize_byos_tool_name, _parse_byos_tool_result
from mcp.models import MCPServer, MCPServerTool
from sandbox.models import Workspace, WorkspaceMembership

User = get_user_model()


class ByosMcpBridgeTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="byos-mcp-user", email="byos-mcp@example.com", password="pw")
        self.workspace = Workspace.objects.create(owner=self.user, name="MCP WS", slug="mcp-ws")
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.user, role="owner")
        self.conversation = Conversation.objects.create(user=self.user, workspace=self.workspace, title="Test")
        self.url = reverse("tool_byos_mcp_bridge")

    def test_token_roundtrip_and_tamper_rejection(self):
        token = issue_byos_mcp_token(
            user=self.user,
            conversation=self.conversation,
            workspace=self.workspace,
            cwd="/workspace/app",
        )
        claims = verify_byos_mcp_token(token)
        self.assertIsNotNone(claims)
        self.assertEqual(claims["u"], str(self.user.pk))
        self.assertEqual(claims["c"], str(self.conversation.uuid))
        self.assertEqual(claims["cwd"], "/workspace/app")
        self.assertIsNone(verify_byos_mcp_token(token + "x"))
        self.assertIsNone(verify_byos_mcp_token(""))

    def test_endpoint_rejects_unauthenticated_requests(self):
        resp = self.client.post(self.url, data=json.dumps({"action": "list"}), content_type="application/json")
        self.assertEqual(resp.status_code, 401)

    def test_list_exposes_neuronrunner_builtins_and_user_mcp_connectors(self):
        server = MCPServer.objects.create(
            user=self.user,
            name="linear",
            transport="http",
            url="https://mcp.linear.app/sse",
            enabled=True,
        )
        MCPServerTool.objects.create(
            server=server,
            name="list_issues",
            description="List Linear issues",
            input_schema={"type": "object", "properties": {}},
        )
        token = issue_byos_mcp_token(user=self.user, conversation=self.conversation, workspace=self.workspace)
        resp = self.client.post(
            self.url,
            data=json.dumps({"action": "list"}),
            content_type="application/json",
            HTTP_AUTHORIZATION=f"Bearer {token}",
        )
        self.assertEqual(resp.status_code, 200)
        names = {tool["name"] for tool in resp.json()["tools"]}
        for expected in ("browser", "desktop", "display_image", "image_search", "memory_add", "note_add", "session_search", "mcp__linear__list_issues"):
            self.assertIn(expected, names)

    def test_call_executes_memory_tool_and_blocks_unexposed_tools(self):
        token = issue_byos_mcp_token(user=self.user, conversation=self.conversation, workspace=self.workspace)
        resp = self.client.post(
            self.url,
            data=json.dumps({
                "action": "call",
                "name": "memory_add",
                "arguments": {"content": "Prefers concise Turkish replies"},
            }),
            content_type="application/json",
            HTTP_AUTHORIZATION=f"Bearer {token}",
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["result"]["status"], "ok")

        blocked = self.client.post(
            self.url,
            data=json.dumps({"action": "call", "name": "shell_exec", "arguments": {"command": "id"}}),
            content_type="application/json",
            HTTP_AUTHORIZATION=f"Bearer {token}",
        )
        self.assertEqual(blocked.status_code, 200)
        self.assertIn("error", blocked.json()["result"])

    def test_tool_name_normalization_and_result_parsing_and_guest_script_syntax(self):
        self.assertEqual(_normalize_byos_tool_name("mcp__neuronrunner__browser"), "browser")
        self.assertEqual(_normalize_byos_tool_name("mcp__neuronrunner__desktop"), "desktop")
        self.assertEqual(_normalize_byos_tool_name("mcp__neuronrunner__display_image"), "display_image")
        self.assertEqual(_normalize_byos_tool_name("mcp__neuronrunner__mcp__linear__list_issues"), "mcp__linear__list_issues")
        self.assertEqual(_parse_byos_tool_result('{"status":"ok","url":"https://example.com"}'), {"status": "ok", "url": "https://example.com"})
        self.assertEqual(_parse_byos_tool_result("plain text", is_error=True), {"output": "plain text", "is_error": True})
        compile(BYOS_MCP_SERVER_SCRIPT, "byos_mcp_server.py", "exec")

    def test_list_hides_memory_tools_when_disabled_or_in_team_workspace(self):
        self.user.memory_enabled = False
        self.user.save(update_fields=["memory_enabled"])
        token = issue_byos_mcp_token(user=self.user, conversation=self.conversation, workspace=self.workspace)
        resp = self.client.post(
            self.url,
            data=json.dumps({"action": "list"}),
            content_type="application/json",
            HTTP_AUTHORIZATION=f"Bearer {token}",
        )
        self.assertEqual(resp.status_code, 200)
        names = {tool["name"] for tool in resp.json()["tools"]}
        for mem_tool in ("memory_add", "memory_replace", "memory_remove", "memory_list", "memory_search"):
            self.assertNotIn(mem_tool, names)
        for kept in ("note_add", "note_search", "session_search"):
            self.assertIn(kept, names)

        # Re-enable personal memory, add a second member to turn it into a team workspace
        self.user.memory_enabled = True
        self.user.save(update_fields=["memory_enabled"])
        teammate = User.objects.create_user(username="byos-teammate", email="tm@example.com", password="pw")
        WorkspaceMembership.objects.create(workspace=self.workspace, user=teammate, role="member")
        resp_team = self.client.post(
            self.url,
            data=json.dumps({"action": "list"}),
            content_type="application/json",
            HTTP_AUTHORIZATION=f"Bearer {token}",
        )
        self.assertEqual(resp_team.status_code, 200)
        team_names = {tool["name"] for tool in resp_team.json()["tools"]}
        for mem_tool in ("memory_add", "memory_replace", "memory_remove", "memory_list", "memory_search"):
            self.assertNotIn(mem_tool, team_names)
        self.assertIn("note_add", team_names)

    def test_call_executes_external_mcp_connector_without_chat_service_crash(self):
        from unittest.mock import patch

        server = MCPServer.objects.create(
            user=self.user,
            name="linear",
            transport="http",
            url="https://mcp.linear.app/sse",
            enabled=True,
        )
        MCPServerTool.objects.create(
            server=server,
            name="list_issues",
            description="List Linear issues",
            input_schema={"type": "object", "properties": {}},
        )
        token = issue_byos_mcp_token(user=self.user, conversation=self.conversation, workspace=self.workspace)
        with patch("mcp.services.execute_tool", return_value=({"issues": ["NR-1"]}, 12)) as mock_exec:
            resp = self.client.post(
                self.url,
                data=json.dumps({
                    "action": "call",
                    "name": "mcp__linear__list_issues",
                    "arguments": {"state": "open"},
                }),
                content_type="application/json",
                HTTP_AUTHORIZATION=f"Bearer {token}",
            )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["result"], {"result": {"issues": ["NR-1"]}})
        mock_exec.assert_called_once()

    def test_build_byos_prompt_omits_memory_instructions_when_unavailable(self):
        from chat.services.byos_runner import build_byos_prompt

        msgs = [{"role": "user", "content": "Check repo status"}]
        with_mem = build_byos_prompt(msgs, has_desktop_mcp=True, memory_allowed=True)
        without_mem = build_byos_prompt(msgs, has_desktop_mcp=True, memory_allowed=False)
        self.assertIn("memory_add", with_mem)
        self.assertIn("note_add", with_mem)
        self.assertNotIn("memory_add", without_mem)
        self.assertNotIn("memory_search", without_mem)
        self.assertIn("note_add", without_mem)
        self.assertIn("<saved_context>", without_mem)
        self.assertIn("/pull-requests?repo=", with_mem)
        self.assertIn("/pull-requests?repo=", without_mem)
        self.assertIn("google-chrome", with_mem)
        self.assertIn('desktop(action="launch", command="google-chrome', with_mem)

    def test_guest_runner_writes_mcp_server_to_user_home_when_var_lib_is_not_writable(self):
        from chat.services.byos_runner import _GUEST_BYOS_RUNNER, normalize_byos_line

        self.assertIn("Path(_home) / '.neuronrunner' / 'byos_mcp_server.py'", _GUEST_BYOS_RUNNER)
        self.assertIn("mcp_local_desktop_only", _GUEST_BYOS_RUNNER)

        # Verify Antigravity call_mcp_tool wrapper & default_api prefix normalization
        wrapped = normalize_byos_line(
            "antigravity_sub",
            json.dumps({
                "event": "step_update",
                "step_update": {
                    "step_index": 1,
                    "step_type": "tool",
                    "state": "ACTIVE",
                    "tool_name": "default_api:call_mcp_tool",
                    "tool_id": "agy_wrap_1",
                    "tool_info": {
                        "name": "call_mcp_tool",
                        "parameters": {
                            "server_name": "neuronrunner",
                            "tool_name": "desktop",
                            "arguments": {"action": "launch", "command": "google-chrome"},
                        },
                    },
                },
            }),
        )
        self.assertEqual(wrapped[0]["name"], "desktop")
        self.assertEqual(json.loads(wrapped[0]["arguments"]), {"action": "launch", "command": "google-chrome"})

    def test_byos_mcp_server_script_converts_desktop_image_url_to_mcp_image_block(self):
        ns: dict = {}
        exec(compile(BYOS_MCP_SERVER_SCRIPT, "byos_mcp_server.py", "exec"), ns)
        ns["_bridge_call"] = lambda _payload: {
            "result": {
                "status": "ok",
                "action": "launch",
                "image_url": "data:image/png;base64,ZmFrZQ==",
            }
        }
        reply = ns["_handle"]({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {"name": "desktop", "arguments": {"action": "launch", "command": "google-chrome"}},
        })
        content = reply["result"]["content"]
        self.assertEqual(len(content), 2)
        self.assertEqual(content[0]["type"], "text")
        self.assertNotIn("image_url", json.loads(content[0]["text"]))
        self.assertEqual(content[1], {"type": "image", "data": "ZmFrZQ==", "mimeType": "image/png"})
