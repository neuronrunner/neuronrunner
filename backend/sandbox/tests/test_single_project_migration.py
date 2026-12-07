from importlib import import_module

from django.apps import apps
from django.contrib.auth import get_user_model
from django.test import TestCase

from chat.models import Conversation
from sandbox.models import Sandbox

migration = import_module('sandbox.migrations.0005_single_project_per_conversation')


class SingleProjectMigrationTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user(username='migration-user', password='x')
        self.a, self.b, self.c = (
            Sandbox.objects.create(user=self.user, slug=slug, display_name=slug, filesystem_path=f'/workspace/{slug}')
            for slug in ('a', 'b', 'c')
        )

    def test_keeps_only_the_latest_project_link(self):
        moved = Conversation.objects.create(user=self.user)
        self.a.conversation = moved
        self.a.save(update_fields=['conversation'])
        for project in (self.a, self.b, self.c):
            project.conversations.add(moved)
        legacy_only = Conversation.objects.create(user=self.user)
        self.b.conversation = legacy_only
        self.b.save(update_fields=['conversation'])

        migration.keep_latest_project_link(apps, None)

        self.assertEqual(list(moved.workspaces.all()), [self.c])
        self.a.refresh_from_db()
        self.b.refresh_from_db()
        self.assertIsNone(self.a.conversation_id)
        self.assertEqual(self.b.conversation_id, legacy_only.uuid)
