"""Tests for NeuronRunner GitHub App Bot auto-review and hybrid PR posting."""
from __future__ import annotations

import hashlib
import hmac
import json
from unittest.mock import MagicMock, patch

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from social_django.models import UserSocialAuth

from sandbox.models import GitHubPRAutoReviewConfig, Sandbox, Workspace, WorkspaceMembership
from sandbox.services.github_app import (
    generate_github_app_jwt,
    get_bot_headers_for_repo,
    get_bot_status_for_repo,
    invalidate_repo_installation_cache,
)
from sandbox.services.pr_auto_review import run_automated_pr_review

User = get_user_model()

_TEST_RSA_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_TEST_PRIVATE_PEM = _TEST_RSA_KEY.private_bytes(
    encoding=serialization.Encoding.PEM,
    format=serialization.PrivateFormat.TraditionalOpenSSL,
    encryption_algorithm=serialization.NoEncryption(),
).decode("utf-8")


def _mock_resp(payload=None, status=200):
    resp = MagicMock(status_code=status, content=b"{}" if payload is not None else b"")
    resp.json.return_value = payload if payload is not None else {}
    return resp


def _sign(body: bytes, secret: str) -> str:
    return "sha256=" + hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()


@override_settings(
    SANDBOX_PROVIDER="docker",
    GITHUB_APP_ID="98765",
    GITHUB_APP_SLUG="neuronrunner",
    GITHUB_APP_PRIVATE_KEY=_TEST_PRIVATE_PEM,
    GITHUB_APP_WEBHOOK_SECRET="app-webhook-secret",
)
class GitHubAppBotTests(TestCase):
    def setUp(self):
        # Repository discovery would otherwise provision a real Docker workspace.
        self.enterContext(patch("sandbox.repository_views.read_repository", return_value={"github_repository": "acme/app"}))
        cache.clear()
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
            extra_data={"access_token": "ghu_user_token"},
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.base = f"/sandbox/sandboxes/{self.env.uuid}"

    def tearDown(self):
        cache.clear()

    def test_generate_jwt_and_cached_installation_token(self):
        token_jwt = generate_github_app_jwt()
        self.assertTrue(len(token_jwt.split(".")) == 3)

        with (
            patch(
                "sandbox.services.github_app.requests.get",
                return_value=_mock_resp({"id": 555}, status=200),
            ) as mock_get,
            patch(
                "sandbox.services.github_app.requests.post",
                return_value=_mock_resp({"token": "ghs_bot_token_1"}, status=201),
            ) as mock_post,
        ):
            headers1, inst1 = get_bot_headers_for_repo("acme/app")
            headers2, inst2 = get_bot_headers_for_repo("acme/app")

        self.assertEqual(inst1, 555)
        self.assertEqual(inst2, 555)
        self.assertEqual(headers1["Authorization"], "Bearer ghs_bot_token_1")
        self.assertEqual(headers2["Authorization"], "Bearer ghs_bot_token_1")
        self.assertEqual(mock_get.call_count, 1)
        self.assertEqual(mock_post.call_count, 1)

        invalidate_repo_installation_cache(repo_full_name="acme/app", installation_id=555)
        with patch(
            "sandbox.services.github_app.requests.get",
            return_value=_mock_resp({}, status=404),
        ):
            status = get_bot_status_for_repo("acme/app")
        self.assertTrue(status["bot_configured"])
        self.assertFalse(status["bot_installed"])
        self.assertEqual(status["posting_identity"], "user")
        self.assertEqual(status["bot_install_url"], "https://github.com/apps/neuronrunner/installations/new")

    def test_auto_review_uses_bot_token_and_never_calls_user_endpoint(self):
        config = GitHubPRAutoReviewConfig.objects.create(
            workspace=self.workspace,
            repo_full_name="acme/app",
            enabled=True,
            post_to_github=True,
            created_by=self.user,
        )

        get_urls: list[str] = []
        post_auths: list[str] = []

        def fake_get(url, headers=None, **kwargs):
            get_urls.append(url)
            if url.endswith("/pulls/12"):
                return _mock_resp({"title": "Fix bug", "body": "", "head": {"sha": "abc1234", "ref": "fix"}, "base": {"ref": "main"}})
            if url.endswith("/pulls/12/files"):
                return _mock_resp([{"filename": "app.py", "status": "modified", "patch": "@@ -1,1 +1,2 @@\n a = 1\n+b = 2"}])
            if url.endswith("/issues/12/comments"):
                return _mock_resp([])
            if url.endswith("/pulls/12/comments"):
                return _mock_resp([])
            return _mock_resp({}, status=404)

        def fake_post(url, headers=None, **kwargs):
            if "api.github.com" in url:
                post_auths.append((headers or {}).get("Authorization", ""))
                return _mock_resp({"html_url": "https://github.com/acme/app/pull/12#issuecomment-1"}, status=201)
            return _mock_resp({
                "choices": [{
                    "message": {
                        "content": json.dumps({
                            "verdict": "comment",
                            "risk": "low",
                            "summary": "Looks clean.",
                            "findings": [],
                        })
                    }
                }]
            })

        with (
            patch(
                "sandbox.services.pr_auto_review.get_bot_headers_for_repo",
                return_value=({"Authorization": "Bearer ghs_bot_live", "Accept": "application/vnd.github+json"}, 555),
            ),
            patch(
                "sandbox.services.pr_auto_review.auxiliary_target",
                return_value={"base_url": "https://llm.example/v1", "api_key": "k", "model": "gpt-test"},
            ),
            patch("sandbox.services.pr_auto_review.requests.get", side_effect=fake_get),
            patch("sandbox.services.pr_auto_review.requests.post", side_effect=fake_post),
        ):
            res = run_automated_pr_review(config, 12)

        self.assertEqual(res["posted_as"], "bot")
        self.assertEqual(res["actor_login"], "neuronrunner[bot]")
        self.assertTrue(res["posted_to_github"])
        self.assertNotIn("https://api.github.com/user", get_urls)
        self.assertEqual(post_auths, ["Bearer ghs_bot_live"])

    def test_github_app_webhook_verifies_hmac_and_queues_enabled_repo(self):
        config = GitHubPRAutoReviewConfig.objects.create(
            workspace=self.workspace,
            repo_full_name="acme/app",
            enabled=True,
            created_by=self.user,
        )
        payload = {
            "action": "opened",
            "installation": {"id": 777},
            "repository": {"full_name": "acme/app"},
            "pull_request": {"number": 19, "draft": False, "head": {"sha": "deadbeef"}},
        }
        raw = json.dumps(payload).encode("utf-8")

        # Bad signature rejected
        bad = self.client.post(
            "/sandbox/webhooks/github/app/",
            data=raw,
            content_type="application/json",
            HTTP_X_GITHUB_EVENT="pull_request",
            HTTP_X_HUB_SIGNATURE_256="sha256=invalid",
        )
        self.assertEqual(bad.status_code, 403)

        # Valid signature queues background review with installation_id
        with patch("sandbox.pr_auto_review_views._WEBHOOK_EXECUTOR.submit") as mock_submit:
            ok = self.client.post(
                "/sandbox/webhooks/github/app/",
                data=raw,
                content_type="application/json",
                HTTP_X_GITHUB_EVENT="pull_request",
                HTTP_X_GITHUB_DELIVERY="deliv-1",
                HTTP_X_HUB_SIGNATURE_256=_sign(raw, "app-webhook-secret"),
            )
        self.assertEqual(ok.status_code, 202)
        self.assertTrue(ok.json()["queued"])
        self.assertEqual(mock_submit.call_count, 1)
        args = mock_submit.call_args.args
        self.assertEqual(args[1], config.uuid)
        self.assertEqual(args[2], 19)
        self.assertEqual(args[5], 777)

    def test_pr_review_rejects_approve_as_bot_and_uses_bot_for_comment(self):
        # Explicit APPROVE as bot must be rejected (400)
        res_block = self.client.post(
            f"{self.base}/github/pull-requests/42/reviews/?path=/workspace/app",
            data={"event": "APPROVE", "body": "LGTM", "post_as": "bot"},
            format="json",
        )
        self.assertEqual(res_block.status_code, 400)

        # auto + APPROVE falls back to user's own GitHub token
        with patch(
            "sandbox.repository_views.requests.post",
            return_value=_mock_resp({"id": 1, "state": "APPROVED", "user": {"login": "dev"}}, status=201),
        ) as mock_post:
            res_approve = self.client.post(
                f"{self.base}/github/pull-requests/42/reviews/?path=/workspace/app",
                data={"event": "APPROVE", "body": "LGTM", "post_as": "auto"},
                format="json",
            )
        self.assertEqual(res_approve.status_code, 201)
        self.assertEqual(res_approve.json()["posted_as"], "user")
        self.assertEqual(mock_post.call_args.kwargs["headers"]["Authorization"], "Bearer ghu_user_token")

        # COMMENT as bot uses installation token when installed & user has repo write access
        with (
            patch(
                "sandbox.services.github_app.get_bot_headers_for_repo",
                return_value=({"Authorization": "Bearer ghs_bot_review", "Accept": "application/vnd.github+json"}, 555),
            ),
            patch(
                "sandbox.services.github_app.verify_user_repo_access_for_bot",
                return_value=True,
            ),
            patch(
                "sandbox.repository_views.requests.post",
                return_value=_mock_resp(
                    {"id": 2, "state": "COMMENTED", "user": {"login": "neuronrunner[bot]"}},
                    status=201,
                ),
            ) as mock_bot_post,
        ):
            res_bot = self.client.post(
                f"{self.base}/github/pull-requests/42/reviews/?path=/workspace/app",
                data={"event": "COMMENT", "body": "AI review findings", "post_as": "bot"},
                format="json",
            )
        self.assertEqual(res_bot.status_code, 201)
        self.assertEqual(res_bot.json()["posted_as"], "bot")
        self.assertEqual(res_bot.json()["review"]["author"], "neuronrunner[bot]")
        self.assertEqual(mock_bot_post.call_args.kwargs["headers"]["Authorization"], "Bearer ghs_bot_review")

    def test_auto_review_config_endpoint_exposes_bot_status(self):
        with patch(
            "sandbox.services.github_app.get_repo_installation_id",
            return_value=888,
        ):
            res = self.client.get(f"{self.base}/github/auto-review-config/?path=/workspace/app")
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertTrue(body["bot_configured"])
        self.assertTrue(body["bot_installed"])
        self.assertEqual(body["bot_login"], "neuronrunner[bot]")
        self.assertEqual(body["posting_identity"], "bot")
        self.assertTrue(body["webhook_registered"])
