"""Tests for two-way GitHub/GitLab synchronization on Issues."""
from unittest.mock import MagicMock, patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from social_django.models import UserSocialAuth

from issues.models import Issue, IssueComment
from sandbox.models import Sandbox, Workspace, WorkspaceMembership

User = get_user_model()


def _resp(payload=None, status=200, headers=None):
    r = MagicMock(status_code=status, headers=headers or {})
    r.json.return_value = payload if payload is not None else {}
    return r


@override_settings(SANDBOX_PROVIDER="docker")
class IssueExternalSyncTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="alice", email="a@example.com", password="pw")
        self.workspace = Workspace.objects.create(owner=self.user, name="WS", slug="ws")
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.user, role="owner")
        self.env = Sandbox.objects.create(
            user=self.user,
            workspace=self.workspace,
            slug="app",
            display_name="app",
            filesystem_path="/workspace/app",
            repo_url="https://github.com/acme/app.git",
            repo_full_name="acme/app",
        )
        UserSocialAuth.objects.create(
            user=self.user,
            provider="github",
            uid="gh-alice",
            extra_data={"access_token": "gh-tok"},
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.base = f"/issues/environments/{self.env.uuid}"

    def test_create_with_sync_external_creates_on_github_and_syncs_updates_and_comments(self):
        gh_created = {
            "number": 88,
            "html_url": "https://github.com/acme/app/issues/88",
            "user": {"login": "alice"},
        }
        with patch("issues.services.external_sync.requests.post", return_value=_resp(gh_created, 201)) as post_mock:
            res = self.client.post(
                f"{self.base}/",
                {"title": "Sync me", "body": "Details", "labels": ["bug"], "sync_external": True},
                format="json",
            )
        self.assertEqual(res.status_code, 201, res.content)
        issue_json = res.json()["issue"]
        self.assertEqual(issue_json["external"]["id"], "88")
        self.assertEqual(post_mock.call_args.kwargs["json"]["labels"], ["bug"])

        # Closing as cancelled pushes state=closed, state_reason=not_planned to GitHub
        with patch("issues.services.external_sync.requests.patch", return_value=_resp({}, 200)) as patch_mock:
            upd = self.client.patch(
                f"{self.base}/{issue_json['number']}/",
                {"status": "cancelled", "title": "Sync me updated"},
                format="json",
            )
        self.assertEqual(upd.status_code, 200)
        sent = patch_mock.call_args.kwargs["json"]
        self.assertEqual(sent["state"], "closed")
        self.assertEqual(sent["state_reason"], "not_planned")
        self.assertEqual(sent["title"], "Sync me updated")

        # Commenting pushes comment to GitHub and stores external_id; editing & deleting syncs too
        with patch("issues.services.external_sync.requests.post", return_value=_resp({"id": 777}, 201)):
            c_res = self.client.post(
                f"{self.base}/{issue_json['number']}/comments/",
                {"body": "First comment"},
                format="json",
            )
        self.assertEqual(c_res.status_code, 201)
        cid = c_res.json()["comment"]["id"]
        self.assertEqual(c_res.json()["comment"]["external_id"], "777")

        with patch("issues.services.external_sync.requests.patch", return_value=_resp({}, 200)) as c_patch:
            edit_res = self.client.patch(
                f"{self.base}/{issue_json['number']}/comments/{cid}/",
                {"body": "Updated comment"},
                format="json",
            )
        self.assertEqual(edit_res.status_code, 200)
        self.assertIn("/issues/comments/777", c_patch.call_args.args[0])

        with patch("issues.services.external_sync.requests.delete", return_value=_resp({}, 204)) as c_del:
            del_res = self.client.delete(f"{self.base}/{issue_json['number']}/comments/{cid}/")
        self.assertEqual(del_res.status_code, 204)
        self.assertIn("/issues/comments/777", c_del.call_args.args[0])

    def test_publish_existing_issue_and_sync_single_issue_with_comments(self):
        local = Issue.objects.create(sandbox=self.env, number=1, title="Local task", body="Todo")
        IssueComment.objects.create(issue=local, body="Initial note", author_user=self.user)

        with patch(
            "issues.services.external_sync.requests.post",
            side_effect=[
                _resp({"number": 55, "html_url": "https://github.com/acme/app/issues/55", "user": {"login": "alice"}}, 201),
                _resp({"id": 901}, 201),
            ],
        ):
            pub = self.client.post(f"{self.base}/1/sync/", {"action": "publish"}, format="json")
        self.assertEqual(pub.status_code, 200, pub.content)
        self.assertEqual(pub.json()["action"], "published")
        self.assertEqual(pub.json()["issue"]["external"]["id"], "55")

        # Now sync remote updates + a new comment from GitHub
        remote_issue = {
            "number": 55,
            "title": "Remote renamed",
            "body": "Updated from GH",
            "state": "closed",
            "state_reason": "completed",
            "labels": [{"name": "enhancement", "color": "a2eeef"}],
        }
        remote_comments = [
            {"id": 901, "body": "Initial note", "user": {"login": "alice"}},
            {"id": 902, "body": "Reply from teammate", "user": {"login": "bob"}, "created_at": "2026-12-10T11:00:00Z"},
        ]
        with patch(
            "issues.services.external_sync.requests.get",
            side_effect=[_resp(remote_issue, 200), _resp(remote_comments, 200)],
        ):
            synced = self.client.post(f"{self.base}/1/sync/", {}, format="json")
        self.assertEqual(synced.status_code, 200, synced.content)
        self.assertEqual(synced.json()["issue"]["title"], "Remote renamed")
        self.assertEqual(synced.json()["issue"]["status"], "done")
        self.assertEqual(synced.json()["comments_imported"], 1)
        self.assertEqual(local.comments.count(), 2)

    def test_environment_sync_imports_new_and_updates_modified_issues(self):
        Issue.objects.create(
            sandbox=self.env,
            number=1,
            title="Old title",
            body="Old",
            status=Issue.STATUS_IN_PROGRESS,
            external_source="github",
            external_id="10",
        )
        gh_list = [
            {"number": 11, "title": "Brand new", "body": "New", "state": "open", "created_at": "2026-12-10T10:00:00Z"},
            {"number": 10, "title": "Renamed on GH", "body": "Old", "state": "open", "created_at": "2026-12-09T10:00:00Z"},
        ]
        with patch("issues.services.importer.requests.get", return_value=_resp(gh_list, 200)):
            res = self.client.post(f"{self.base}/sync/", {"state": "all"}, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.json(), {"provider": "github", "imported": 1, "updated": 1, "skipped": 0, "truncated": False})
        existing = Issue.objects.get(sandbox=self.env, external_id="10")
        self.assertEqual(existing.title, "Renamed on GH")
        # Preserves granular open status in_progress when still open on GitHub!
        self.assertEqual(existing.status, Issue.STATUS_IN_PROGRESS)
