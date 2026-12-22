"""Keep live generation workers distinguishable from abandoned requests.

While a request runs, the heartbeat also tells the runtime (VM) its chat uses that it is busy. An agent
CLI's own tool calls never pass through the backend, so without this the runtime would look idle — and
be stopped — whenever the browser that started the run stops sending its usage heartbeat (lost network,
a background tab, a sleeping laptop, a closed tab).
"""
import logging
from threading import Event, Thread

from django.db import close_old_connections
from django.utils import timezone

from chat.models import Request

logger = logging.getLogger(__name__)
# Well under the shortest runtime idle stop (cloud VMs stop 30 s after their last touch).
HEARTBEAT_INTERVAL_SECONDS = 10


def _request_project(request):
    """The project (sandbox) whose runtime the request's conversation runs its tools in, or None."""
    from sandbox.models import Sandbox
    from sandbox.services.sandbox_service import SandboxBootstrapService

    conversation = getattr(request, "conversation", None)
    project = SandboxBootstrapService.conversation_project(conversation) if conversation is not None else None
    if project is not None:
        return project
    workspace_id = getattr(request, "workspace_id", None)
    if not workspace_id:
        return None
    return Sandbox.objects.filter(workspace_id=workspace_id).order_by("created_at").first()


class RequestHeartbeat:
    def __init__(self, request):
        self.request = request
        self.stop = Event()
        self.thread = None

    def pulse(self):
        now = timezone.now()
        updated = Request.objects.filter(pk=self.request.pk, status__in=("pending", "processing")).update(last_activity_at=now)
        if updated:
            self.request.last_activity_at = now
        return bool(updated)

    def touch_runtime(self):
        """Mark the request's runtime as in use so no idle timer stops it under a running agent."""
        from core.extensions import registry as ext_registry
        from sandbox.services.sandbox_session import get_sandbox_manager

        project = _request_project(self.request)
        if project is None:
            return
        conversation = getattr(self.request, "conversation", None)
        # Local runtimes: refresh the idle window the sandbox manager's cleanup reads.
        status = get_sandbox_manager().update_activity(
            str(project.uuid), runtime=getattr(conversation, "runtime_name", "") or ""
        )
        # Remote runtimes (cloud VMs): extend their auto-stop deadline.
        object_id = (status or {}).get("object_id") or project.sandbox_object_id
        if object_id:
            ext_registry.runtime.touch_active_runtime(object_id)

    def _run(self):
        try:
            while not self.stop.wait(HEARTBEAT_INTERVAL_SECONDS):
                try:
                    close_old_connections()
                except Exception:
                    logger.exception("Could not refresh DB connections for request %s", self.request.pk)
                try:
                    if not self.pulse():
                        break
                except Exception:
                    logger.exception("Could not update heartbeat for request %s", self.request.pk)
                try:
                    self.touch_runtime()
                except Exception:
                    logger.exception("Could not keep the runtime of request %s awake", self.request.pk)
        finally:
            try:
                close_old_connections()
            except Exception:
                pass

    def __enter__(self):
        if isinstance(self.request, Request) and self.request.pk and self.pulse():
            self.thread = Thread(target=self._run, daemon=True)
            self.thread.start()
        return self

    def __exit__(self, *exc):
        self.stop.set()
        if self.thread is not None:
            self.thread.join(timeout=1)
