"""Create (or update) a user from the command line, for self-hosted installs.

Used by the installer to create the first admin without needing e-mail
delivery, and by `neuronrunner adduser` for teammates.

The password is read from the environment variable named by --password-env
(never from argv, so it does not show up in `ps`). When it is not provided a
random one is generated and printed once.
"""
import os
import secrets

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.core.validators import validate_email
from django.core.exceptions import ValidationError

from sandbox.services.sandbox_service import SandboxBootstrapService


class Command(BaseCommand):
    help = "Create a user (optionally a superuser) with a password; idempotent."

    def add_arguments(self, parser):
        parser.add_argument("--email", required=True)
        parser.add_argument("--username", default="")
        parser.add_argument("--admin", action="store_true", help="Make the user a staff superuser.")
        parser.add_argument(
            "--password-env",
            default="NR_USER_PASSWORD",
            help="Name of the environment variable holding the password.",
        )
        parser.add_argument(
            "--reset-password",
            action="store_true",
            help="Set the password even if the user already exists.",
        )

    def handle(self, *args, **options):
        User = get_user_model()
        email = options["email"].strip().lower()
        try:
            validate_email(email)
        except ValidationError as exc:
            raise CommandError(f"Invalid email: {email}") from exc

        username = (options["username"] or email.split("@", 1)[0]).strip()
        if not username:
            raise CommandError("Username must not be empty.")

        password = os.environ.get(options["password_env"], "")
        generated = False
        if not password:
            password = secrets.token_urlsafe(14)
            generated = True

        user = User.objects.filter(email__iexact=email).first()
        created = user is None
        if created:
            if User.objects.filter(username=username).exists():
                raise CommandError(f"Username '{username}' is already taken.")
            user = User(username=username, email=email, signup_method="cli")
            user.set_password(password)
        elif options["reset_password"]:
            user.set_password(password)
        else:
            generated = False  # existing password is left alone

        if options["admin"]:
            user.is_staff = True
            user.is_superuser = True
        user.is_active = True
        user.save()
        SandboxBootstrapService.ensure_personal_workspace(user)

        if created:
            self.stdout.write(self.style.SUCCESS(f"Created user {user.username} <{email}>"))
        elif options["reset_password"]:
            self.stdout.write(self.style.SUCCESS(f"Updated password for {user.username} <{email}>"))
        else:
            self.stdout.write(f"User {user.username} <{email}> already exists; password unchanged.")
        if generated and (created or options["reset_password"]):
            self.stdout.write(f"GENERATED_PASSWORD={password}")
