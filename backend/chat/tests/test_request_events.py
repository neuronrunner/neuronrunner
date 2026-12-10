import asyncio
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from channels.testing import WebsocketCommunicator
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from chat.models import Conversation, Request as ChatRequest
from chat.services.request_events import (
    clear_request_events,
    emit_request_event,
    get_latest_request_seq,
    read_request_events,
)
from sandbox.consumers import RequestStatusConsumer

User = get_user_model()


class RequestEventBusTests(TestCase):
    def test_emit_and_replay_after_seq(self):
        rid = str(uuid.uuid4())
        try:
            ev1 = emit_request_event(rid, "delta", {"content_delta": "Hel", "content_offset": 0}, broadcast=False)
            ev2 = emit_request_event(rid, "delta", {"content_delta": "lo", "content_offset": 3}, broadcast=False)
            ev3 = emit_request_event(rid, "title", {"title": "Greeting"}, broadcast=False)

            self.assertEqual([ev1["seq"], ev2["seq"], ev3["seq"]], [1, 2, 3])
            self.assertEqual(get_latest_request_seq(rid), 3)

            events, has_gap, latest_seq = read_request_events(rid, after_seq=1)
            self.assertFalse(has_gap)
            self.assertEqual(latest_seq, 3)
            self.assertEqual([e["seq"] for e in events], [2, 3])
            self.assertEqual(events[0]["data"]["content_delta"], "lo")
            self.assertEqual(events[1]["type"], "title")
        finally:
            clear_request_events(rid)

    def test_http_events_fallback_endpoint(self):
        user = User.objects.create_user(email="events@example.com", username="events_user", password="password123")
        conv = Conversation.objects.create(user=user, title="Events Test")
        req = ChatRequest.objects.create(
            user=user,
            conversation=conv,
            status="processing",
            partial_content="Hello",
        )
        rid = str(req.uuid)
        try:
            emit_request_event(rid, "delta", {"content_delta": "Hello", "content_offset": 0}, broadcast=False)
            emit_request_event(rid, "delta", {"content_delta": " world", "content_offset": 5}, broadcast=False)

            client = APIClient()
            client.force_authenticate(user=user)
            resp = client.get(f"/requests/{rid}/events/?after_seq=1")
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertFalse(body["has_gap"])
            self.assertEqual(body["latest_seq"], 2)
            self.assertEqual(len(body["events"]), 1)
            self.assertEqual(body["events"][0]["seq"], 2)
            self.assertEqual(body["events"][0]["data"]["content_delta"], " world")
            self.assertIsNone(body["request"])
        finally:
            clear_request_events(rid)

    def test_websocket_after_seq_replay(self):
        rid = str(uuid.uuid4())
        user = SimpleNamespace(uuid="user-1")
        try:
            emit_request_event(rid, "delta", {"content_delta": "A", "content_offset": 0}, broadcast=False)
            emit_request_event(rid, "delta", {"content_delta": "B", "content_offset": 1}, broadcast=False)

            async def run():
                socket = WebsocketCommunicator(RequestStatusConsumer.as_asgi(), f"/ws/chat/request/{rid}/")
                socket.scope["url_route"] = {"kwargs": {"request_uuid": rid}}
                with patch("sandbox.consumers._get_user_from_token", new=AsyncMock(return_value=user)), \
                     patch.object(RequestStatusConsumer, "_get_request_user_id", new=AsyncMock(return_value="user-1")), \
                     patch.object(RequestStatusConsumer, "_get_serialized_request", new=AsyncMock(return_value={"uuid": rid, "status": "processing"})):
                    connected, _ = await socket.connect()
                    self.assertTrue(connected)
                    await socket.send_json_to({"type": "auth", "token": "valid-token", "after_seq": 1})
                    replayed = await socket.receive_json_from()
                    self.assertEqual(replayed["type"], "request_event")
                    self.assertEqual(replayed["event"]["seq"], 2)
                    self.assertEqual(replayed["event"]["data"]["content_delta"], "B")
                    await socket.disconnect()

            asyncio.run(run())
        finally:
            clear_request_events(rid)
