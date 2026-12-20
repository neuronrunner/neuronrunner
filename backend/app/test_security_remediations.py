import json
from decimal import Decimal
from unittest.mock import Mock, patch

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from sandbox.models import Sandbox, Workspace, WorkspaceMembership
from utils.ssrf import is_safe_external_url

User = get_user_model()


class UserProfilePrivacySecurityTests(TestCase):
    def setUp(self):
        self.user_a = User.objects.create_user(
            username="alice",
            email="alice@example.com",
            password="StrongPassword123!",
        )

        self.user_b = User.objects.create_user(
            username="bob",
            email="bob@example.com",
            password="StrongPassword456!",
        )
        self.client = APIClient()

    def test_anonymous_user_cannot_see_sensitive_fields(self):
        response = self.client.get(f"/users/{self.user_a.username}/")
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["username"], "alice")
        self.assertNotIn("email", data)
        self.assertNotIn("memory_enabled", data)

    def test_other_user_cannot_see_sensitive_fields(self):
        self.client.force_authenticate(self.user_b)
        response = self.client.get(f"/users/{self.user_a.username}/")
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["username"], "alice")
        self.assertNotIn("email", data)
        self.assertNotIn("memory_enabled", data)

    def test_owner_can_see_own_sensitive_fields(self):
        self.client.force_authenticate(self.user_a)
        response = self.client.get("/users/me/")
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["username"], "alice")
        self.assertEqual(data["email"], "alice@example.com")
        self.assertIn("memory_enabled", data)


class PasswordValidationAndSecurityTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            username="securityuser",
            email="sec@example.com",
            password="InitialStrongPassword123!",
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_change_password_requires_correct_current_password(self):
        response = self.client.post("/users/change-password/", {
            "current_password": "WrongPassword!",
            "new_password": "NewStrongPassword123!",
        }, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertIn("Current password is incorrect", response.json().get("error", ""))

    def test_change_password_validates_new_password_strength(self):
        response = self.client.post("/users/change-password/", {
            "current_password": "InitialStrongPassword123!",
            "new_password": "123",
        }, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertTrue(bool(response.json().get("error")))

    def test_change_password_succeeds_with_valid_password(self):
        response = self.client.post("/users/change-password/", {
            "current_password": "InitialStrongPassword123!",
            "new_password": "BrandNewStrongPassword456!",
        }, format="json")
        self.assertEqual(response.status_code, 200)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password("BrandNewStrongPassword456!"))


class SSRFProtectionTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            username="ssrfuser",
            email="ssrf@example.com",
            password="StrongPassword123!",
        )
        self.workspace = Workspace.objects.create(name="SSRF Workspace", slug="ssrf-ws", owner=self.user)
        WorkspaceMembership.objects.create(
            workspace=self.workspace,
            user=self.user,
            role="owner",
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_ssrf_detector_blocks_dangerous_addresses(self):
        dangerous_targets = [
            "http://127.0.0.1:8000/api",
            "http://localhost:3000",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.5:9000",
            "http://192.168.1.100/admin",
            "http://172.16.1.1/internal",
            "http://[::1]/",
            "ftp://example.com",
            "file:///etc/passwd",
        ]
        for target in dangerous_targets:
            safe, err = is_safe_external_url(target)
            self.assertFalse(safe, f"Target {target} should be blocked, but was allowed! Err: {err}")

    def test_test_custom_model_view_blocks_private_url(self):
        response = self.client.post(
            f"/sandbox/workspaces/{self.workspace.uuid}/custom-models/test/",
            {
                "provider": "custom",
                "external_model_id": "test-model",
                "custom_base_url": "http://127.0.0.1:8000",
            },
            format="json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertFalse(response.json().get("success"))
        self.assertIn("Disallowed custom endpoint URL", response.json().get("error", ""))


class GithubOAuthSecurityTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            username="oauthuser",
            email="oauth@example.com",
            password="StrongPassword123!",
        )
        self.client = APIClient()

    @override_settings(
        SOCIAL_AUTH_GITHUB_KEY="test-id",
        SOCIAL_AUTH_GITHUB_SECRET="test-secret",
        FRONTEND_BASE_URL="https://app.neuronrunner.com",
        CORS_ALLOWED_ORIGINS=["https://app.neuronrunner.com"],
    )
    def test_callback_never_uses_wildcard_target_origin(self):
        from urllib.parse import parse_qs, urlsplit

        start_res = self.client.get("/auth/github/login/")
        self.assertEqual(start_res.status_code, 302)
        state = parse_qs(urlsplit(start_res.url).query)["state"][0]

        mock_token = Mock(status_code=200)
        mock_token.json.return_value = {"access_token": "gh_secret_token", "scope": "repo"}

        mock_profile = Mock(status_code=200, headers={"X-OAuth-Scopes": "repo"})
        mock_profile.json.return_value = {"id": 999999, "login": "oauthuser", "email": "oauth@example.com"}

        mock_emails = Mock(status_code=200)
        mock_emails.json.return_value = [{"email": "oauth@example.com", "primary": True, "verified": True}]

        with patch("requests.post", return_value=mock_token), \
             patch("requests.get", side_effect=[mock_profile, mock_emails]):
            response = self.client.get("/auth/github/callback/", {"code": "fakecode", "state": state})

        self.assertEqual(response.status_code, 200)
        content = response.content.decode("utf-8")

        # Must NOT use wildcard "*"
        self.assertNotIn('postMessage(payload, "*")', content)
        # Must target the frontend base URL
        self.assertIn('https://app.neuronrunner.com', content)

    @override_settings(
        SOCIAL_AUTH_GITHUB_KEY="test-id",
        SOCIAL_AUTH_GITHUB_SECRET="test-secret",
        FRONTEND_BASE_URL="https://app.neuronrunner.com",
        CORS_ALLOWED_ORIGINS=["https://app.neuronrunner.com"],
    )
    def test_github_oauth_prevents_account_takeover_by_username_collision(self):
        from urllib.parse import parse_qs, urlsplit

        # Victim exists with username "victor" and victim's email
        victim = User.objects.create_user(
            username="victor",
            email="victor@company.com",
            password="VictimSecretPassword123!",
        )

        start_res = self.client.get("/auth/github/login/")
        self.assertEqual(start_res.status_code, 302)
        state = parse_qs(urlsplit(start_res.url).query)["state"][0]

        mock_token = Mock(status_code=200)
        mock_token.json.return_value = {"access_token": "gh_attacker_token", "scope": "repo"}

        # Attacker on GitHub has login "victor" but a completely different email
        mock_profile = Mock(status_code=200, headers={"X-OAuth-Scopes": "repo"})
        mock_profile.json.return_value = {"id": 1234567, "login": "victor", "email": "attacker@evil.com"}

        mock_emails = Mock(status_code=200)
        mock_emails.json.return_value = [{"email": "attacker@evil.com", "primary": True, "verified": True}]

        with patch("requests.post", return_value=mock_token), \
             patch("requests.get", side_effect=[mock_profile, mock_emails]):
            response = self.client.get("/auth/github/callback/", {"code": "attacker_code", "state": state})

        self.assertEqual(response.status_code, 200)

        # Attacker must NOT have taken over victim's user account
        victim.refresh_from_db()
        self.assertEqual(victim.email, "victor@company.com")
        from social_django.models import UserSocialAuth
        self.assertFalse(UserSocialAuth.objects.filter(user=victim).exists())

        # A new, separate user must have been created for the attacker
        attacker_user = User.objects.filter(email="attacker@evil.com").first()
        self.assertIsNotNone(attacker_user)
        self.assertNotEqual(attacker_user.pk, victim.pk)
        self.assertTrue(attacker_user.username.startswith("victor_"))

    @override_settings(
        SOCIAL_AUTH_GITHUB_KEY="test-id",
        SOCIAL_AUTH_GITHUB_SECRET="test-secret",
        FRONTEND_BASE_URL="http://localhost:3000",
        CORS_ALLOWED_ORIGINS=["http://localhost:3000", "https://neuronrunner.com"],
    )
    def test_login_preserves_allowed_opener_origin_in_signed_state(self):
        from urllib.parse import parse_qs, urlsplit

        start_res = self.client.get("/auth/github/login/", {"origin": "https://neuronrunner.com"})
        self.assertEqual(start_res.status_code, 302)
        self.assertEqual(start_res.headers.get("Cross-Origin-Opener-Policy"), "unsafe-none")
        state = parse_qs(urlsplit(start_res.url).query)["state"][0]
        self.assertTrue(state.startswith("ghlogin:"))

        mock_token = Mock(status_code=200)
        mock_token.json.return_value = {"access_token": "gh_secret_token", "scope": "repo"}
        mock_profile = Mock(status_code=200, headers={"X-OAuth-Scopes": "repo"})
        mock_profile.json.return_value = {"id": 999999, "login": "oauthuser", "email": "oauth@example.com"}
        mock_emails = Mock(status_code=200)
        mock_emails.json.return_value = [{"email": "oauth@example.com", "primary": True, "verified": True}]

        with patch("requests.post", return_value=mock_token), \
             patch("requests.get", side_effect=[mock_profile, mock_emails]):
            cb_res = self.client.get("/auth/github/callback/", {"code": "fakecode", "state": state})

        self.assertEqual(cb_res.status_code, 200)
        content = cb_res.content.decode("utf-8")
        self.assertIn('window.opener.postMessage(payload, "https://neuronrunner.com")', content)
        self.assertNotIn("http://localhost:3000", content)

    @override_settings(
        SOCIAL_AUTH_GITHUB_KEY="test-id",
        SOCIAL_AUTH_GITHUB_SECRET="test-secret",
        FRONTEND_BASE_URL="https://app.neuronrunner.com",
        CORS_ALLOWED_ORIGINS=["https://app.neuronrunner.com"],
    )
    def test_login_rejects_untrusted_origin_and_tampered_state(self):
        from urllib.parse import parse_qs, urlsplit

        start_res = self.client.get("/auth/github/login/", {"origin": "https://evil.example"})
        self.assertEqual(start_res.status_code, 302)
        state = parse_qs(urlsplit(start_res.url).query)["state"][0]

        with patch("requests.post") as mock_post:
            tampered_res = self.client.get("/auth/github/callback/", {"code": "fakecode", "state": state + "tampered"})
        self.assertEqual(tampered_res.status_code, 400)
        mock_post.assert_not_called()

        mock_token = Mock(status_code=200)
        mock_token.json.return_value = {"access_token": "gh_secret_token", "scope": "repo"}
        mock_profile = Mock(status_code=200, headers={"X-OAuth-Scopes": "repo"})
        mock_profile.json.return_value = {"id": 999999, "login": "oauthuser", "email": "oauth@example.com"}
        mock_emails = Mock(status_code=200)
        mock_emails.json.return_value = [{"email": "oauth@example.com", "primary": True, "verified": True}]

        with patch("requests.post", return_value=mock_token), \
             patch("requests.get", side_effect=[mock_profile, mock_emails]):
            cb_res = self.client.get("/auth/github/callback/", {"code": "fakecode", "state": state})

        self.assertEqual(cb_res.status_code, 200)
        content = cb_res.content.decode("utf-8")
        self.assertIn('window.opener.postMessage(payload, "https://app.neuronrunner.com")', content)
        self.assertNotIn("https://evil.example", content)


class RateLimitingSecurityTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            username="rateuser",
            email="rate@example.com",
            password="StrongPassword123!",
        )
        self.client = APIClient()

    def test_login_throttling_enforced(self):
        client = APIClient()
        # Rate limit is 10/minute: first 10 requests are processed (HTTP 400), 11th returns 429
        for _ in range(10):
            res = client.post("/auth/login/", {"username": "rateuser", "password": "wrong"}, format="json")
            self.assertEqual(res.status_code, 400)

        # 11th request must be throttled with 429
        res = client.post("/auth/login/", {"username": "rateuser", "password": "wrong"}, format="json")
        self.assertEqual(res.status_code, 429)

    def test_change_password_throttling_enforced(self):
        client = APIClient()
        client.force_authenticate(self.user)
        # Rate limit is 10/minute: first 10 requests are processed (HTTP 400), 11th returns 429
        for _ in range(10):
            res = client.post("/users/change-password/", {"current_password": "wrong", "new_password": "NewStrongPass1!"}, format="json")
            self.assertEqual(res.status_code, 400)

        # 11th request must be throttled
        res = client.post("/users/change-password/", {"current_password": "wrong", "new_password": "NewStrongPass1!"}, format="json")
        self.assertEqual(res.status_code, 429)

    def setUp(self):
        self.user = User.objects.create_user(
            username="boxuser",
            email="box@example.com",
            password="StrongPassword123!",
        )
        self.workspace = Workspace.objects.create(name="Box Workspace", slug="box-ws", owner=self.user)
        WorkspaceMembership.objects.create(
            workspace=self.workspace,
            user=self.user,
            role="owner",
        )
        self.sandbox = Sandbox.objects.create(
            user=self.user,
            workspace=self.workspace,
            filesystem_path="/workspace/main",
            display_name="main",
            slug="main",
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_git_clone_command_rejects_path_traversal_in_repo_name(self):
        malicious_urls = [
            "https://github.com/foo/../..",
            "https://github.com/foo/.git",
            "https://github.com/foo/bar;rm -rf",
        ]
        for url in malicious_urls:
            response = self.client.post(
                f"/sandbox/sandboxes/{self.sandbox.uuid}/git-clone-command/",
                {"repo_url": url},
                format="json",
            )
            self.assertEqual(response.status_code, 400)

    def test_file_upload_rejects_path_traversal(self):
        with patch("sandbox.views._has_running_vm", return_value=True):
            file = SimpleUploadedFile("test.txt", b"hello world")
            response = self.client.post(
                f"/sandbox/sandboxes/{self.sandbox.uuid}/files/upload/",
                {
                    "file": file,
                    "filename": "/workspace/../../etc/passwd",
                },
                format="multipart",
            )
            self.assertEqual(response.status_code, 400)
            self.assertIn("Path traversal", response.json().get("error", ""))

    def test_view_throttle_scopes_are_configured(self):
        from authentication.views import GithubOAuthCallbackView, GithubOAuthStartView
        from sandbox.views import SandboxFileUploadView, WorkspaceMembersView

        self.assertEqual(getattr(SandboxFileUploadView, "throttle_scope", None), "file_upload")
        self.assertEqual(getattr(WorkspaceMembersView, "throttle_scope", None), "send_invitation")
        self.assertEqual(getattr(GithubOAuthStartView, "throttle_scope", None), "oauth_start")
        self.assertEqual(getattr(GithubOAuthCallbackView, "throttle_scope", None), "oauth_callback")

    def test_message_attachment_sanitizes_filename(self):
        import os
        from chat.models import Conversation, Message
        from chat.views.predict import _create_message_attachments

        conv = Conversation.objects.create(user=self.user)
        msg = Message.objects.create(conversation=conv, role="user", content="hello")
        uploaded = SimpleUploadedFile("../../../etc/shadow", b"dummy content")

        written_paths = []
        def fake_write(project, dest, content):
            written_paths.append(dest)

        with patch("sandbox.services.sandbox_service.SandboxBootstrapService.conversation_project", return_value=self.sandbox), \
             patch("sandbox.services.volume_tools.write_file", side_effect=fake_write):
            _create_message_attachments(msg, [uploaded])

        self.assertEqual(len(written_paths), 1)
        self.assertEqual(written_paths[0], "/workspace/.uploads/shadow")
        self.assertNotIn("..", written_paths[0])

    def test_user_serializer_rejects_duplicate_email_and_username(self):
        from user.serializers import UserSerializer
        other_user = User.objects.create_user(
            username="otheruser",
            email="other@example.com",
            password="StrongPassword123!",
        )
        serializer = UserSerializer(self.user, data={"email": "other@example.com"}, partial=True)
        self.assertFalse(serializer.is_valid())
        self.assertIn("email", serializer.errors)

        serializer2 = UserSerializer(self.user, data={"username": "OTHERUSER"}, partial=True)
        self.assertFalse(serializer2.is_valid())
        self.assertIn("username", serializer2.errors)


class DesktopOAuthAndOriginTests(TestCase):
    def setUp(self):
        from django.core.cache import cache

        cache.clear()
        self.user = User.objects.create_user(
            username="desktopuser",
            email="desktop@example.com",
            password="StrongPassword123!",
        )
        self.client = APIClient()

    def tearDown(self):
        from django.core.cache import cache

        cache.clear()
        super().tearDown()

    @staticmethod
    def _pkce():
        import base64
        import hashlib
        verifier = "a" * 48
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
        return verifier, challenge

    @override_settings(
        SOCIAL_AUTH_GITHUB_KEY="test-id",
        SOCIAL_AUTH_GITHUB_SECRET="test-secret",
        FRONTEND_BASE_URL="https://app.neuronrunner.com",
        CORS_ALLOWED_ORIGINS=["https://app.neuronrunner.com"],
        CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache", "LOCATION": "desktop-oauth-github-test"}},
    )
    def test_github_desktop_pkce_flow_and_one_time_exchange(self):
        from urllib.parse import parse_qs, urlsplit

        verifier, challenge = self._pkce()
        nonce = "desktop_nonce_1234567890"
        desktop_redirect = "http://127.0.0.1:51234/oauth/callback"

        start_res = self.client.get(
            "/auth/github/login/",
            {
                "origin": "http://127.0.0.1:51234",
                "nonce": nonce,
                "desktop": "1",
                "desktop_redirect": desktop_redirect,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
            },
        )
        self.assertEqual(start_res.status_code, 302)
        state = parse_qs(urlsplit(start_res.url).query)["state"][0]

        mock_token = Mock(status_code=200)
        mock_token.json.return_value = {"access_token": "gh_desktop_token", "scope": "repo"}
        mock_profile = Mock(status_code=200, headers={"X-OAuth-Scopes": "repo"})
        mock_profile.json.return_value = {"id": 888888, "login": "desktopuser", "email": "desktop@example.com"}
        mock_emails = Mock(status_code=200)
        mock_emails.json.return_value = [{"email": "desktop@example.com", "primary": True, "verified": True}]

        with patch("requests.post", return_value=mock_token), \
             patch("requests.get", side_effect=[mock_profile, mock_emails]), \
             patch("sandbox.services.sandbox_service.SandboxBootstrapService.ensure_personal_workspace"):
            cb_res = self.client.get("/auth/github/callback/", {"code": "ghcode", "state": state})

        self.assertEqual(cb_res.status_code, 302)
        parsed = urlsplit(cb_res.url)
        self.assertEqual(f"{parsed.scheme}://{parsed.netloc}{parsed.path}", desktop_redirect)
        qs = parse_qs(parsed.query)
        self.assertEqual(qs["state"][0], nonce)
        exchange_code = qs["code"][0]
        # Tokens must never appear in the redirect URL
        self.assertNotIn("token", qs)
        self.assertNotIn("refresh", qs)

        # Separate client (no browser cookies!) redeems code with PKCE verifier
        desktop_client = APIClient()
        bad_res = desktop_client.post(
            "/auth/github/result/",
            {"code": exchange_code, "code_verifier": "b" * 48, "nonce": nonce},
            format="json",
        )
        self.assertEqual(bad_res.status_code, 403)

        # Replaying after failed attempt also fails because code is strictly one-time
        replay_res = desktop_client.post(
            "/auth/github/result/",
            {"code": exchange_code, "code_verifier": verifier, "nonce": nonce},
            format="json",
        )
        self.assertEqual(replay_res.status_code, 400)

        # Fresh flow succeeds with matching verifier
        start_res2 = self.client.get(
            "/auth/github/login/",
            {
                "origin": "http://127.0.0.1:51234",
                "nonce": nonce,
                "desktop": "1",
                "desktop_redirect": desktop_redirect,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
            },
        )
        state2 = parse_qs(urlsplit(start_res2.url).query)["state"][0]
        with patch("requests.post", return_value=mock_token), \
             patch("requests.get", side_effect=[mock_profile, mock_emails]), \
             patch("sandbox.services.sandbox_service.SandboxBootstrapService.ensure_personal_workspace"):
            cb_res2 = self.client.get("/auth/github/callback/", {"code": "ghcode2", "state": state2})
        exchange_code2 = parse_qs(urlsplit(cb_res2.url).query)["code"][0]

        ok_res = desktop_client.post(
            "/auth/github/result/",
            {"code": exchange_code2, "code_verifier": verifier, "nonce": nonce},
            format="json",
        )
        self.assertEqual(ok_res.status_code, 200)
        body = ok_res.json()
        self.assertTrue(body.get("token"))
        self.assertTrue(body.get("refresh"))
        self.assertEqual(body["user"]["username"], "desktopuser")

    @override_settings(
        SOCIAL_AUTH_GOOGLE_OAUTH2_KEY="google-client-id",
        SOCIAL_AUTH_GOOGLE_OAUTH2_SECRET="google-client-secret",
        FRONTEND_BASE_URL="https://app.neuronrunner.com",
        CORS_ALLOWED_ORIGINS=["https://app.neuronrunner.com"],
        CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache", "LOCATION": "desktop-oauth-google-test"}},
    )
    def test_google_desktop_pkce_flow_and_rejects_evil_redirect(self):
        from urllib.parse import parse_qs, urlsplit

        verifier, challenge = self._pkce()
        nonce = "google_nonce_1234567890"
        desktop_redirect = "http://127.0.0.1:52345/oauth/callback"

        start_res = self.client.get(
            "/auth/google/login/",
            {
                "origin": "http://127.0.0.1:52345",
                "nonce": nonce,
                "desktop": "1",
                "desktop_redirect": desktop_redirect,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
            },
        )
        self.assertEqual(start_res.status_code, 302)
        self.assertIn("accounts.google.com", start_res.url)
        state = parse_qs(urlsplit(start_res.url).query)["state"][0]

        mock_token = Mock(status_code=200)
        mock_token.json.return_value = {"access_token": "google_access_xyz"}
        mock_backend = Mock()
        mock_backend.do_auth.return_value = self.user

        with patch("requests.post", return_value=mock_token), \
             patch("authentication.views.load_strategy"), \
             patch("authentication.views.load_backend", return_value=mock_backend), \
             patch("sandbox.services.sandbox_service.SandboxBootstrapService.ensure_personal_workspace"):
            cb_res = self.client.get("/auth/google/callback/", {"code": "gcode", "state": state})

        self.assertEqual(cb_res.status_code, 302)
        parsed = urlsplit(cb_res.url)
        self.assertEqual(f"{parsed.scheme}://{parsed.netloc}{parsed.path}", desktop_redirect)
        exchange_code = parse_qs(parsed.query)["code"][0]

        desktop_client = APIClient()
        ok_res = desktop_client.post(
            "/auth/google/result/",
            {"code": exchange_code, "code_verifier": verifier, "nonce": nonce},
            format="json",
        )
        self.assertEqual(ok_res.status_code, 200)
        self.assertEqual(ok_res.json()["user"]["username"], "desktopuser")

        # Evil redirect URL must never be honored
        from authentication.views import _is_allowed_desktop_redirect
        self.assertFalse(_is_allowed_desktop_redirect("https://evil.example/oauth/callback"))
        self.assertFalse(_is_allowed_desktop_redirect("http://127.0.0.1:80/oauth/callback"))
        self.assertTrue(_is_allowed_desktop_redirect("http://127.0.0.1:41937/oauth/callback"))
        self.assertTrue(_is_allowed_desktop_redirect("neuronrunner://auth/callback"))

    def test_websocket_regex_origin_validator_allows_desktop_loopback(self):
        from urllib.parse import urlparse
        from app.asgi import RegexOriginValidator

        validator = RegexOriginValidator(
            lambda scope, receive, send: None,
            ["https://app.neuronrunner.com", "http://127.0.0.1:41937"],
            [r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$"],
        )
        self.assertTrue(validator.valid_origin(urlparse("https://app.neuronrunner.com")))
        self.assertTrue(validator.valid_origin(urlparse("http://127.0.0.1:41937")))
        self.assertTrue(validator.valid_origin(urlparse("http://127.0.0.1:54321")))
        self.assertFalse(validator.valid_origin(urlparse("https://evil.example")))
        self.assertFalse(validator.valid_origin(urlparse("http://127.0.0.1.evil.example")))
