"""REST API for native, environment-scoped issues."""
from __future__ import annotations

from django.core.exceptions import ValidationError as DjangoValidationError
from django.shortcuts import get_object_or_404
from rest_framework import status as http
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from chat.models import Conversation
from issues.models import Issue, IssueComment
from issues.services import external_sync, importer
from issues.services import issue_service as svc
from issues.services.issue_service import IssueError
from sandbox.models import WorkspaceMembership
from sandbox.views import _get_accessible_project, _is_admin


def _error(exc: IssueError) -> Response:
    return Response({"error": exc.message, "code": exc.code}, status=exc.status)


def _int_param(request, name: str, default: int) -> int:
    try:
        return int(request.query_params.get(name) or default)
    except (TypeError, ValueError):
        return default


def _get_issue(user, sandbox_uuid, number):
    sandbox = _get_accessible_project(user, sandbox_uuid)
    issue = get_object_or_404(svc.issue_queryset(sandbox), number=number)
    return sandbox, issue


def _can_delete(user, sandbox, issue: Issue) -> bool:
    if _is_admin(user) or issue.creator_user_id == user.pk:
        return True
    if not sandbox.workspace_id:
        return sandbox.user_id == user.pk
    return WorkspaceMembership.objects.filter(
        workspace_id=sandbox.workspace_id,
        user=user,
        role__in=(WorkspaceMembership.ROLE_OWNER, WorkspaceMembership.ROLE_ADMIN),
    ).exists()


class EnvironmentIssuesView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, sandbox_uuid):
        sandbox = _get_accessible_project(request.user, sandbox_uuid)
        try:
            rows, has_next = svc.list_issues(
                sandbox,
                state=request.query_params.get("state") or "open",
                status=request.query_params.get("status") or None,
                query=request.query_params.get("q") or "",
                page=_int_param(request, "page", 1),
                per_page=_int_param(request, "per_page", svc.DEFAULT_PER_PAGE),
            )
        except IssueError as exc:
            return _error(exc)
        return Response(
            {
                "environment_id": str(sandbox.uuid),
                "issues": [svc.serialize_issue(row) for row in rows],
                "has_next": has_next,
                "counts": svc.issue_counts(sandbox),
            }
        )

    def post(self, request, sandbox_uuid):
        sandbox = _get_accessible_project(request.user, sandbox_uuid)
        data = request.data if isinstance(request.data, dict) else {}
        sync_external = bool(data.get("sync_external"))
        try:
            title = svc.clean_title(data.get("title"))
            body = svc.clean_body(data.get("body", ""))
            priority = svc.clean_priority(data.get("priority") or Issue.PRIORITY_NONE)
            labels = svc.clean_labels(data.get("labels"))
            status = svc.clean_status(data.get("status") or Issue.STATUS_TODO)
            ext_meta: dict[str, str] = {}
            if sync_external:
                ext_meta = external_sync.create_external_issue(
                    sandbox,
                    request.user,
                    title=title,
                    body=body,
                    labels=labels,
                    status=status,
                    provider=data.get("provider") or None,
                )
            issue = svc.create_issue(
                sandbox=sandbox,
                title=title,
                body=body,
                priority=priority,
                labels=labels,
                status=status,
                user=request.user,
                **ext_meta,
            )
        except IssueError as exc:
            return _error(exc)
        return Response({"issue": svc.serialize_issue(issue, comment_count=0)}, status=http.HTTP_201_CREATED)


class IssueDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, sandbox_uuid, number):
        _, issue = _get_issue(request.user, sandbox_uuid, number)
        return Response({"issue": svc.serialize_issue(issue)})

    def patch(self, request, sandbox_uuid, number):
        sandbox, issue = _get_issue(request.user, sandbox_uuid, number)
        data = request.data if isinstance(request.data, dict) else {}
        try:
            svc.update_issue(issue, data, allowed=svc.USER_EDITABLE_FIELDS)
        except IssueError as exc:
            return _error(exc)
        if issue.external_source and issue.external_id and data.get("sync_external", True) is not False:
            changed_keys = set(data.keys()) & {"title", "body", "labels", "status"}
            if changed_keys:
                external_sync.push_issue_update_to_external(sandbox, issue, request.user, changed_keys)
        _, issue = _get_issue(request.user, sandbox_uuid, number)
        return Response({"issue": svc.serialize_issue(issue)})

    def delete(self, request, sandbox_uuid, number):
        sandbox, issue = _get_issue(request.user, sandbox_uuid, number)
        if not _can_delete(request.user, sandbox, issue):
            return Response(
                {"error": "Only the author or a workspace admin can delete this issue.", "code": "forbidden"},
                status=http.HTTP_403_FORBIDDEN,
            )
        issue.delete()
        return Response(status=http.HTTP_204_NO_CONTENT)


class IssueCommentsView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, sandbox_uuid, number):
        _, issue = _get_issue(request.user, sandbox_uuid, number)
        comments = issue.comments.select_related("author_user").order_by("created_at")
        return Response(
            {
                "issue_number": issue.number,
                "comments": [svc.serialize_comment(c) for c in comments],
            }
        )

    def post(self, request, sandbox_uuid, number):
        sandbox, issue = _get_issue(request.user, sandbox_uuid, number)
        data = request.data if isinstance(request.data, dict) else {}
        try:
            comment = svc.add_comment(issue, data.get("body"), user=request.user)
        except IssueError as exc:
            return _error(exc)
        if issue.external_source and issue.external_id and data.get("sync_external", True) is not False:
            external_sync.push_comment_to_external(sandbox, issue, comment, request.user)
        return Response({"comment": svc.serialize_comment(comment)}, status=http.HTTP_201_CREATED)


class IssueCommentDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def _can_modify_comment(self, user, sandbox, issue: Issue, comment: IssueComment) -> bool:
        if _is_admin(user) or comment.author_user_id == user.pk:
            return True
        return _can_delete(user, sandbox, issue)

    def patch(self, request, sandbox_uuid, number, comment_id):
        sandbox, issue = _get_issue(request.user, sandbox_uuid, number)
        comment = get_object_or_404(issue.comments.select_related("author_user"), pk=comment_id)
        if not self._can_modify_comment(request.user, sandbox, issue, comment):
            return Response(
                {"error": "Only the comment author or a workspace admin can edit this comment.", "code": "forbidden"},
                status=http.HTTP_403_FORBIDDEN,
            )
        data = request.data if isinstance(request.data, dict) else {}
        try:
            svc.update_comment(comment, data.get("body"))
        except IssueError as exc:
            return _error(exc)
        if issue.external_source and comment.external_id:
            external_sync.update_external_comment(sandbox, issue, comment, request.user)
        return Response({"comment": svc.serialize_comment(comment)})

    def delete(self, request, sandbox_uuid, number, comment_id):
        sandbox, issue = _get_issue(request.user, sandbox_uuid, number)
        comment = get_object_or_404(issue.comments, pk=comment_id)
        if not self._can_modify_comment(request.user, sandbox, issue, comment):
            return Response(
                {"error": "Only the comment author or a workspace admin can delete this comment.", "code": "forbidden"},
                status=http.HTTP_403_FORBIDDEN,
            )
        if issue.external_source and comment.external_id:
            external_sync.delete_external_comment(sandbox, issue, comment, request.user)
        comment.delete()
        return Response(status=http.HTTP_204_NO_CONTENT)


class IssueAssignAgentView(APIView):
    """Link the agent conversation the UI just started to this issue."""

    permission_classes = [IsAuthenticated]

    def post(self, request, sandbox_uuid, number):
        sandbox, issue = _get_issue(request.user, sandbox_uuid, number)
        conversation_id = request.data.get("conversation_id")
        try:
            conversation = Conversation.objects.filter(pk=conversation_id, user=request.user).first()
        except (DjangoValidationError, ValueError, TypeError):  # malformed UUID
            conversation = None
        bound = bool(
            conversation
            and (
                sandbox.conversation_id == conversation.pk
                or sandbox.conversations.filter(pk=conversation.pk).exists()
            )
        )
        if not bound:
            return Response(
                {"error": "Conversation was not found in this environment.", "code": "conversation_not_found"},
                status=http.HTTP_400_BAD_REQUEST,
            )
        svc.assign_agent(issue, conversation, user=request.user, branch=request.data.get("branch") or "")
        _, issue = _get_issue(request.user, sandbox_uuid, number)
        return Response({"issue": svc.serialize_issue(issue)})


class IssueImportView(APIView):
    """Import issues from the environment's GitHub/GitLab repository (one-off, no sync)."""

    permission_classes = [IsAuthenticated]

    def post(self, request, sandbox_uuid):
        sandbox = _get_accessible_project(request.user, sandbox_uuid)
        try:
            result = importer.import_issues(
                sandbox,
                request.user,
                provider=request.data.get("provider") or None,
                state=request.data.get("state") or "open",
            )
        except IssueError as exc:
            return _error(exc)
        return Response(result.as_dict())


class IssueUnassignAgentView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, sandbox_uuid, number):
        _, issue = _get_issue(request.user, sandbox_uuid, number)
        svc.unassign_agent(issue, user=request.user)
        _, issue = _get_issue(request.user, sandbox_uuid, number)
        return Response({"issue": svc.serialize_issue(issue)})


class EnvironmentIssuesSyncView(APIView):
    """Two-way pull/refresh of issues (creating new + updating modified) from GitHub or GitLab."""

    permission_classes = [IsAuthenticated]

    def post(self, request, sandbox_uuid):
        sandbox = _get_accessible_project(request.user, sandbox_uuid)
        data = request.data if isinstance(request.data, dict) else {}
        try:
            result = external_sync.sync_environment_issues(
                sandbox,
                request.user,
                provider=data.get("provider") or None,
                state=data.get("state") or "all",
            )
        except IssueError as exc:
            return _error(exc)
        return Response(result)


class IssueExternalSyncView(APIView):
    """Publish a native issue to GitHub/GitLab, or refresh an already-linked issue + its comments."""

    permission_classes = [IsAuthenticated]

    def post(self, request, sandbox_uuid, number):
        sandbox, issue = _get_issue(request.user, sandbox_uuid, number)
        data = request.data if isinstance(request.data, dict) else {}
        action = str(data.get("action") or "").strip().lower()
        try:
            if not issue.external_source or action == "publish":
                external_sync.publish_issue_to_external(
                    sandbox,
                    issue,
                    request.user,
                    provider=data.get("provider") or None,
                )
                _, refreshed = _get_issue(request.user, sandbox_uuid, number)
                return Response({"issue": svc.serialize_issue(refreshed), "action": "published", "comments_imported": 0})
            sync_info = external_sync.sync_single_issue_from_external(sandbox, issue, request.user)
            _, refreshed = _get_issue(request.user, sandbox_uuid, number)
            return Response({
                "issue": svc.serialize_issue(refreshed),
                "action": "synced",
                "comments_imported": sync_info.get("comments_imported", 0),
            })
        except IssueError as exc:
            return _error(exc)


class EnvironmentIssueMembersView(APIView):
    """List workspace members who can be assigned to issues in this environment."""

    permission_classes = [IsAuthenticated]

    def get(self, request, sandbox_uuid):
        sandbox = _get_accessible_project(request.user, sandbox_uuid)
        members: list[dict[str, str]] = []
        seen_ids: set[str] = set()

        def _add_user(u):
            if not u or not getattr(u, "pk", None):
                return
            uid = str(u.pk)
            if uid in seen_ids:
                return
            seen_ids.add(uid)
            members.append({
                "id": uid,
                "name": svc._user_name(u),
                "username": getattr(u, "username", "") or "",
            })

        if sandbox.workspace_id:
            _add_user(sandbox.workspace.owner)
            for m in WorkspaceMembership.objects.filter(workspace_id=sandbox.workspace_id).select_related("user"):
                _add_user(m.user)
        else:
            _add_user(sandbox.user)
        return Response({"members": members})
