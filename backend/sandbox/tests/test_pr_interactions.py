"""Tests for full in-app GitHub Pull Request lifecycle & CI endpoints."""
from unittest.mock import MagicMock, patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from social_django.models import UserSocialAuth

from issues.models import Issue
from sandbox.models import Sandbox, Workspace, WorkspaceMembership

User = get_user_model()


def _mock_resp(payload=None, status=200, headers=None, text=""):
    resp = MagicMock(status_code=status, headers=headers or {}, content=b"{}" if payload is not None else b"", text=text)
    resp.json.return_value = payload if payload is not None else {}
    return resp


@override_settings(SANDBOX_PROVIDER="docker")
class PullRequestInteractionsTests(TestCase):
    def setUp(self):
        # Repository discovery would otherwise provision a real Docker workspace.
        self.enterContext(patch("sandbox.repository_views.read_repository", return_value={"github_repository": "acme/app"}))
        self.user = User.objects.create_user(username="dev", email="dev@example.com", password="pw")
        self.workspace = Workspace.objects.create(owner=self.user, name="Team", slug="team")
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
            uid="gh-1",
            extra_data={"access_token": "gh-secret"},
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.base = f"/sandbox/sandboxes/{self.env.uuid}"

    def test_patch_pr_title_state_and_draft_toggle(self):
        pr_payload = {
            "number": 42,
            "node_id": "PR_kwDO123",
            "title": "Updated PR",
            "state": "open",
            "draft": False,
            "body": "New body",
            "user": {"login": "dev"},
            "head": {"ref": "feat/ui", "sha": "111aaa"},
            "base": {"ref": "main", "sha": "222bbb"},
        }
        with patch("sandbox.repository_views.requests.patch", return_value=_mock_resp(pr_payload)) as mock_patch:
            res = self.client.patch(
                f"{self.base}/github/pull-requests/42/?path=/workspace/app",
                {"title": "Updated PR", "body": "New body", "state": "open"},
                format="json",
            )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.json()["pull_request"]["title"], "Updated PR")
        self.assertEqual(mock_patch.call_args.kwargs["json"]["title"], "Updated PR")

        # Toggle draft -> ready via GraphQL
        draft_pr = {**pr_payload, "draft": True}
        ready_pr = {**pr_payload, "draft": False}
        with patch("sandbox.repository_views.requests.get", side_effect=[_mock_resp(draft_pr), _mock_resp(ready_pr)]), patch(
            "sandbox.repository_views.requests.post",
            return_value=_mock_resp({"data": {"markPullRequestReadyForReview": {"pullRequest": {"isDraft": False}}}}),
        ) as gql_post:
            res = self.client.patch(
                f"{self.base}/github/pull-requests/42/?path=/workspace/app",
                {"draft": False},
                format="json",
            )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertFalse(res.json()["pull_request"]["draft"])
        self.assertIn("markPullRequestReadyForReview", gql_post.call_args.kwargs["json"]["query"])

    def test_merge_pr_deletes_branch_and_auto_closes_linked_issue(self):
        linked_issue = Issue.objects.create(
            sandbox=self.env,
            number=1,
            title="Build PR UI",
            status=Issue.STATUS_IN_REVIEW,
            pr_number=42,
            branch="feat/pr-ui",
        )
        with patch(
            "sandbox.repository_views.requests.get",
            return_value=_mock_resp({
                "head": {"ref": "feat/pr-ui", "repo": {"full_name": "acme/app"}},
                "base": {"ref": "main"},
            }),
        ), patch(
            "sandbox.repository_views.requests.put",
            return_value=_mock_resp({"merged": True, "sha": "deadbeef", "message": "Pull Request successfully merged"}),
        ) as mock_put, patch(
            "sandbox.repository_views.requests.delete",
            return_value=_mock_resp({}, status=204),
        ) as mock_del:
            res = self.client.post(
                f"{self.base}/github/pull-requests/42/merge/",
                {
                    "path": "/workspace/app",
                    "merge_method": "squash",
                    "commit_title": "feat: PR UI (#42)",
                    "delete_branch": True,
                },
                format="json",
            )
        self.assertEqual(res.status_code, 200, res.content)
        data = res.json()
        self.assertTrue(data["merged"])
        self.assertTrue(data["branch_deleted"])
        self.assertEqual(data["closed_issues"], [1])
        self.assertEqual(mock_put.call_args.kwargs["json"]["merge_method"], "squash")
        self.assertIn("git/refs/heads/feat/pr-ui", mock_del.call_args.args[0])
        linked_issue.refresh_from_db()
        self.assertEqual(linked_issue.status, Issue.STATUS_DONE)
        self.assertIsNotNone(linked_issue.closed_at)

    def test_post_edit_delete_general_and_inline_comments(self):
        # General comment
        with patch(
            "sandbox.repository_views.requests.post",
            return_value=_mock_resp(
                {"id": 101, "body": "LGTM!", "user": {"login": "dev"}, "created_at": "2026-12-10T10:00:00Z"},
                status=201,
            ),
        ) as mock_post:
            res = self.client.post(
                f"{self.base}/github/pull-requests/42/comments/?path=/workspace/app",
                {"body": "LGTM!"},
                format="json",
            )
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.json()["comment"]["type"], "issue_comment")
        self.assertIn("/issues/42/comments", mock_post.call_args.args[0])

        # Inline diff review comment
        with patch(
            "sandbox.repository_views.requests.post",
            return_value=_mock_resp(
                {
                    "id": 202,
                    "body": "Check null case",
                    "path": "src/main.py",
                    "line": 18,
                    "side": "RIGHT",
                    "user": {"login": "dev"},
                },
                status=201,
            ),
        ) as mock_inline:
            res_inline = self.client.post(
                f"{self.base}/github/pull-requests/42/comments/?path=/workspace/app",
                {"body": "Check null case", "path": "src/main.py", "line": 18, "side": "RIGHT", "commit_id": "abc123"},
                format="json",
            )
        self.assertEqual(res_inline.status_code, 201, res_inline.content)
        self.assertEqual(res_inline.json()["comment"]["type"], "review_comment")
        self.assertIn("/pulls/42/comments", mock_inline.call_args.args[0])

        # Edit & delete comment
        with patch(
            "sandbox.repository_views.requests.patch",
            return_value=_mock_resp({"id": 101, "body": "Edited!", "user": {"login": "dev"}}),
        ):
            res_edit = self.client.patch(
                f"{self.base}/github/pull-requests/42/comments/101/?path=/workspace/app",
                {"body": "Edited!", "type": "issue_comment"},
                format="json",
            )
        self.assertEqual(res_edit.status_code, 200)
        self.assertEqual(res_edit.json()["comment"]["body"], "Edited!")

        with patch("sandbox.repository_views.requests.delete", return_value=_mock_resp({}, status=204)):
            res_del = self.client.delete(
                f"{self.base}/github/pull-requests/42/comments/101/?path=/workspace/app&type=issue_comment"
            )
        self.assertEqual(res_del.status_code, 204)

    def test_submit_and_list_reviews(self):
        with patch(
            "sandbox.repository_views.requests.post",
            return_value=_mock_resp(
                {"id": 500, "state": "APPROVED", "body": "Ship it!", "user": {"login": "reviewer"}},
                status=200,
            ),
        ):
            res = self.client.post(
                f"{self.base}/github/pull-requests/42/reviews/",
                {"path": "/workspace/app", "event": "APPROVE", "body": "Ship it!"},
                format="json",
            )
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.json()["review"]["state"], "APPROVED")

    def test_check_logs_and_rerun(self):
        run_payload = {
            "id": 900,
            "name": "pytest",
            "status": "completed",
            "conclusion": "failure",
            "output": {"title": "2 tests failed", "summary": "AssertionError", "annotations_count": 0},
        }
        redirect_resp = _mock_resp({}, status=302, headers={"Location": "https://pipelines.actions.githubusercontent.com/logs/1"})
        blob_resp = _mock_resp(None, status=200, text="FAILED tests/test_app.py::test_login - AssertionError")
        with patch(
            "sandbox.repository_views.requests.get",
            side_effect=[_mock_resp(run_payload), redirect_resp, blob_resp],
        ) as mock_get:
            res = self.client.get(f"{self.base}/github/pull-requests/42/checks/900/?path=/workspace/app")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertIn("AssertionError", res.json()["logs"])
        # Ensure GitHub Authorization header is NOT forwarded to external blob storage redirect
        self.assertNotIn("headers", mock_get.call_args_list[2].kwargs)

        with patch("sandbox.repository_views.requests.post", return_value=_mock_resp({}, status=201)):
            rerun = self.client.post(
                f"{self.base}/github/pull-requests/42/checks/900/",
                {"path": "/workspace/app"},
                format="json",
            )
        self.assertEqual(rerun.status_code, 200)
        self.assertTrue(rerun.json()["rerun_requested"])

    def test_batch_pull_request_statuses(self):
        gql_payload = {
            "data": {
                "repository": {
                    "pr95": {
                        "number": 95,
                        "reviewDecision": "CHANGES_REQUESTED",
                        "mergeable": "MERGEABLE",
                        "commits": {"nodes": [{"commit": {"statusCheckRollup": {"state": "FAILURE"}}}]},
                    },
                    "pr96": {
                        "number": 96,
                        "reviewDecision": None,
                        "mergeable": "CONFLICTING",
                        "commits": {"nodes": [{"commit": {"statusCheckRollup": None}}]},
                    },
                    "pr97": None,
                }
            }
        }
        with patch("sandbox.repository_views.requests.post", return_value=_mock_resp(gql_payload)) as mock_post:
            res = self.client.get(f"{self.base}/github/pull-requests/statuses/?path=/workspace/app&numbers=95,96,97,95")
        self.assertEqual(res.status_code, 200, res.content)
        statuses = res.json()["statuses"]
        self.assertEqual(statuses["95"], {"checks": "failure", "review": "changes_requested", "conflicts": False})
        self.assertEqual(statuses["96"], {"checks": None, "review": None, "conflicts": True})
        self.assertNotIn("97", statuses)
        sent = mock_post.call_args.kwargs["json"]
        self.assertEqual(sent["variables"], {"owner": "acme", "name": "app"})
        self.assertEqual(sent["query"].count("pullRequest(number:"), 3)

    def test_batch_pull_request_statuses_rejects_bad_numbers(self):
        res = self.client.get(f"{self.base}/github/pull-requests/statuses/?path=/workspace/app&numbers=1,abc")
        self.assertEqual(res.status_code, 400)

    def test_explicit_repo_lookup_and_merged_commit_statuses(self):
        bad_repo = self.client.get(f"{self.base}/github/pull-requests/42/?repo=../etc/passwd")
        self.assertEqual(bad_repo.status_code, 400)

        pr_payload = {
            "number": 42,
            "title": "Add CI card",
            "state": "open",
            "user": {"login": "dev"},
            "head": {"ref": "feat/ci-card", "sha": "abc123"},
            "base": {"ref": "main", "sha": "def456"},
            "additions": 40,
            "deletions": 5,
            "changed_files": 2,
            "commits": 1,
        }
        runs_payload = {
            "check_runs": [
                {"id": 1, "name": "CI/backend", "status": "completed", "conclusion": "success", "output": {"title": "OK"}},
            ]
        }
        statuses_payload = {
            "statuses": [
                {"id": 2, "context": "Vercel", "state": "pending", "description": "Building preview", "target_url": "https://vercel.com/build"},
                {"id": 3, "context": "CI/backend", "state": "failure", "description": "duplicate ignored"},
            ]
        }
        with patch("sandbox.repository_views.read_repository") as mock_vm, patch(
            "sandbox.repository_views.requests.get",
            side_effect=[_mock_resp(pr_payload), _mock_resp(runs_payload), _mock_resp(statuses_payload)],
        ):
            pr_res = self.client.get(f"{self.base}/github/pull-requests/42/?repo=acme/subrepo")
            checks_res = self.client.get(f"{self.base}/github/pull-requests/42/checks/?repo=acme/subrepo&ref=abc123")
        mock_vm.assert_not_called()
        self.assertEqual(pr_res.status_code, 200, pr_res.content)
        self.assertEqual(pr_res.json()["repository"], "acme/subrepo")
        self.assertEqual(checks_res.status_code, 200, checks_res.content)
        names = [c["name"] for c in checks_res.json()["checks"]]
        self.assertEqual(names, ["CI/backend", "Vercel"])
        self.assertEqual(checks_res.json()["checks"][0]["conclusion"], "success")
        self.assertEqual(checks_res.json()["checks"][1]["status"], "in_progress")
