from datetime import timedelta
from unittest.mock import Mock, patch

from django.test import TestCase
from django.utils import timezone

from chat.constants import GENERATION_CANCELED_ERROR
from chat.models import Request
from chat.services.request_heartbeat import RequestHeartbeat
from chat.views.serializers import maybe_mark_request_timed_out


class RequestTimeoutTests(TestCase):
    def request(self, **kwargs):
        request = Request.objects.create(status="processing", started_at=timezone.now())
        Request.objects.filter(pk=request.pk).update(started_at=timezone.now() - timedelta(hours=2), **kwargs)
        request.refresh_from_db()
        return request

    def test_live_worker_can_run_for_hours_without_being_failed(self):
        request = self.request(last_activity_at=timezone.now() - timedelta(seconds=30))
        self.assertFalse(maybe_mark_request_timed_out(request))
        request.refresh_from_db()
        self.assertEqual(request.status, "processing")

    def test_abandoned_worker_is_failed_after_ten_minutes_without_heartbeat(self):
        request = self.request(last_activity_at=timezone.now() - timedelta(minutes=11))
        self.assertTrue(maybe_mark_request_timed_out(request))
        request.refresh_from_db()
        self.assertEqual(request.status, "failed")
        self.assertIn("without a worker heartbeat", request.error_message)
        self.assertGreater(request.duration_seconds, 7100)

    def test_old_requests_without_heartbeat_still_time_out(self):
        self.assertTrue(maybe_mark_request_timed_out(self.request()))

    def test_pending_request_timeout_is_preserved(self):
        request = Request.objects.create()
        Request.objects.filter(pk=request.pk).update(created_at=timezone.now() - timedelta(minutes=6))
        request.refresh_from_db()
        self.assertTrue(maybe_mark_request_timed_out(request))
        self.assertIn("pending without starting", request.error_message)

    def test_recent_heartbeat_wins_against_stale_poll(self):
        stale = self.request(last_activity_at=timezone.now() - timedelta(minutes=11))
        self.assertTrue(RequestHeartbeat(Request.objects.get(pk=stale.pk)).pulse())
        self.assertFalse(maybe_mark_request_timed_out(stale))
        self.assertEqual(stale.status, "processing")

    def test_completion_wins_against_stale_poll(self):
        stale = self.request()
        Request.objects.filter(pk=stale.pk).update(status="completed")
        self.assertFalse(maybe_mark_request_timed_out(stale))
        self.assertEqual(stale.status, "completed")

    def test_canceled_request_is_not_timed_out_or_revived(self):
        request = self.request(error_message=GENERATION_CANCELED_ERROR)
        self.assertFalse(maybe_mark_request_timed_out(request))
        Request.objects.filter(pk=request.pk).update(status="canceled")
        self.assertFalse(RequestHeartbeat(request).pulse())

    def test_heartbeat_starts_immediately_and_stops_with_worker(self):
        request = self.request()
        thread = Mock()
        with patch("chat.services.request_heartbeat.Thread", return_value=thread):
            with RequestHeartbeat(request) as heartbeat:
                request.refresh_from_db()
                self.assertIsNotNone(request.last_activity_at)
                thread.start.assert_called_once()
                self.assertFalse(heartbeat.stop.is_set())
            self.assertTrue(heartbeat.stop.is_set())
            thread.join.assert_called_once_with(timeout=1)

    def test_heartbeat_continues_during_silent_model_or_tool_call(self):
        heartbeat = RequestHeartbeat(self.request())
        with patch.object(heartbeat.stop, "wait", side_effect=[False, False, True]), patch.object(heartbeat, "pulse", return_value=True) as pulse:
            heartbeat._run()
        self.assertEqual(pulse.call_count, 2)

    def test_worker_heartbeat_ends_when_request_is_finalized(self):
        heartbeat = RequestHeartbeat(self.request())
        with patch.object(heartbeat.stop, "wait", return_value=False), patch.object(heartbeat, "pulse", return_value=False) as pulse:
            heartbeat._run()
        pulse.assert_called_once()

    def test_heartbeat_keeps_the_runtime_of_a_running_agent_awake(self):
        heartbeat = RequestHeartbeat(self.request())
        with patch.object(heartbeat.stop, "wait", side_effect=[False, False, True]), \
                patch.object(heartbeat, "pulse", return_value=True), \
                patch.object(heartbeat, "touch_runtime") as touch:
            heartbeat._run()
        self.assertEqual(touch.call_count, 2)

    def test_touch_runtime_extends_the_conversation_runtime(self):
        from chat.models import Conversation
        from sandbox.models import Sandbox

        user = __import__("django.contrib.auth", fromlist=["get_user_model"]).get_user_model().objects.create_user(
            username="heartbeat-user"
        )
        conversation = Conversation.objects.create(user=user)
        project = Sandbox.objects.create(user=user, display_name="p", slug="p", sandbox_object_id="vm-object-1")
        project.conversations.add(conversation)
        request = self.request()
        Request.objects.filter(pk=request.pk).update(conversation=conversation)
        request.refresh_from_db()
        manager = Mock()
        manager.update_activity.return_value = {"object_id": "vm-object-1"}
        touch = Mock()
        with patch("sandbox.services.sandbox_session.get_sandbox_manager", return_value=manager), \
                patch("core.extensions.registry.runtime.touch_active_runtime", touch):
            RequestHeartbeat(request).touch_runtime()
        manager.update_activity.assert_called_once_with(str(project.uuid), runtime="")
        touch.assert_called_once_with("vm-object-1")

    def test_heartbeat_survives_close_old_connections_error(self):
        heartbeat = RequestHeartbeat(self.request())
        with patch.object(heartbeat.stop, "wait", side_effect=[False, False, True]), \
                patch("chat.services.request_heartbeat.close_old_connections", side_effect=[RuntimeError("stale"), None, None]), \
                patch.object(heartbeat, "pulse", return_value=True) as pulse, \
                patch.object(heartbeat, "touch_runtime"):
            heartbeat._run()
        self.assertEqual(pulse.call_count, 2)

    def test_background_worker_marks_request_failed_when_stream_escapes(self):
        from chat.models import Conversation
        from chat.services.chat_service import ChatService

        user = __import__("django.contrib.auth", fromlist=["get_user_model"]).get_user_model().objects.create_user(
            username="bg-fail-user"
        )
        conversation = Conversation.objects.create(user=user)
        request = Request.objects.create(conversation=conversation, user=user, status="processing", started_at=timezone.now())

        service = ChatService.__new__(ChatService)
        service.conversation = conversation
        service.current_request = request
        service._start_title_generation = Mock(side_effect=RuntimeError("boom before stream"))
        service._generate_stream_events = Mock(return_value=iter(()))

        class InlineThread:
            def __init__(self, target=None, daemon=True):
                self._target = target

            def start(self):
                self._target()

        with patch("chat.services.chat_service.Thread", InlineThread), \
                patch("chat.services.request_heartbeat.Thread", Mock()):
            service.start_background_generation()

        request.refresh_from_db()
        self.assertEqual(request.status, "failed")
        self.assertIn("boom before stream", request.error_message)

    def test_raise_if_canceled_tolerates_transient_db_error(self):
        from chat.services.chat_service import ChatService

        request = self.request()
        service = ChatService.__new__(ChatService)
        service.current_request = request
        service._last_cancel_check = 0.0

        with patch("chat.services.chat_service.is_request_cancelled", return_value=False), \
                patch.object(request, "refresh_from_db", side_effect=RuntimeError("connection closed")), \
                patch("chat.services.chat_service.close_old_connections") as close_conns:
            service._raise_if_canceled(force=True)
        close_conns.assert_called_once()
