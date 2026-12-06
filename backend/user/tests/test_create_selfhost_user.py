import os
from io import StringIO
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase


class CreateSelfhostUserTests(TestCase):
    def run_cmd(self, *args, env=None):
        out = StringIO()
        with mock.patch.dict(os.environ, env or {}, clear=False):
            call_command("create_selfhost_user", *args, stdout=out)
        return out.getvalue()

    def test_creates_admin_with_password_from_env(self):
        out = self.run_cmd("--email", "Admin@Example.com", "--admin", env={"NR_USER_PASSWORD": "s3cret-pass-123"})
        User = get_user_model()
        user = User.objects.get(email="admin@example.com")
        self.assertTrue(user.is_superuser and user.is_staff)
        self.assertTrue(user.check_password("s3cret-pass-123"))
        self.assertEqual(user.username, "admin")
        self.assertNotIn("GENERATED_PASSWORD", out)

    def test_generates_password_when_missing(self):
        env = {k: v for k, v in os.environ.items() if k != "NR_USER_PASSWORD"}
        with mock.patch.dict(os.environ, env, clear=True):
            out = StringIO()
            call_command("create_selfhost_user", "--email", "a@example.com", stdout=out)
        line = [l for l in out.getvalue().splitlines() if l.startswith("GENERATED_PASSWORD=")][0]
        password = line.split("=", 1)[1]
        self.assertTrue(get_user_model().objects.get(email="a@example.com").check_password(password))

    def test_is_idempotent_and_keeps_password(self):
        self.run_cmd("--email", "a@example.com", env={"NR_USER_PASSWORD": "first-pass-1"})
        out = self.run_cmd("--email", "a@example.com", "--admin", env={"NR_USER_PASSWORD": "second-pass-2"})
        user = get_user_model().objects.get(email="a@example.com")
        self.assertIn("already exists", out)
        self.assertTrue(user.check_password("first-pass-1"))
        self.assertTrue(user.is_superuser)  # promotion still applies

    def test_reset_password(self):
        self.run_cmd("--email", "a@example.com", env={"NR_USER_PASSWORD": "first-pass-1"})
        self.run_cmd("--email", "a@example.com", "--reset-password", env={"NR_USER_PASSWORD": "second-pass-2"})
        self.assertTrue(get_user_model().objects.get(email="a@example.com").check_password("second-pass-2"))

    def test_rejects_bad_email_and_taken_username(self):
        with self.assertRaises(CommandError):
            self.run_cmd("--email", "not-an-email")
        self.run_cmd("--email", "a@example.com", "--username", "bob", env={"NR_USER_PASSWORD": "x-pass-123"})
        with self.assertRaises(CommandError):
            self.run_cmd("--email", "b@example.com", "--username", "bob", env={"NR_USER_PASSWORD": "x-pass-123"})

    def test_creates_personal_workspace(self):
        from sandbox.models import WorkspaceMembership

        self.run_cmd("--email", "a@example.com", env={"NR_USER_PASSWORD": "x-pass-123"})
        user = get_user_model().objects.get(email="a@example.com")
        self.assertTrue(WorkspaceMembership.objects.filter(user=user).exists())

    def test_existing_inactive_user_is_not_reactivated(self):
        User = get_user_model()
        u = User(username="gone", email="gone@example.com", is_active=False)
        u.set_password("x")
        u.save()
        out = self.run_cmd("--email", "gone@example.com", env={"NR_USER_PASSWORD": "s3cret-pass-123"})
        u.refresh_from_db()
        self.assertFalse(u.is_active)
        self.assertIn("deactivated", out)

    def test_admin_flag_promotes_existing_user_with_notice(self):
        User = get_user_model()
        u = User(username="bob", email="bob@example.com")
        u.set_password("x")
        u.save()
        out = self.run_cmd("--email", "bob@example.com", "--admin", env={"NR_USER_PASSWORD": "s3cret-pass-123"})
        u.refresh_from_db()
        self.assertTrue(u.is_superuser)
        self.assertIn("Promoted", out)

    def test_username_collision_and_explicit_username(self):
        self.run_cmd("--email", "john@a.com", env={"NR_USER_PASSWORD": "s3cret-pass-123"})
        with self.assertRaises(CommandError):
            self.run_cmd("--email", "john@b.com", env={"NR_USER_PASSWORD": "s3cret-pass-123"})
        self.run_cmd("--email", "john@b.com", "--username", "john2", env={"NR_USER_PASSWORD": "s3cret-pass-123"})
        self.assertTrue(get_user_model().objects.filter(username="john2").exists())

    def test_weak_password_rejected(self):
        with self.assertRaises(CommandError):
            self.run_cmd("--email", "w@example.com", env={"NR_USER_PASSWORD": "123"})

