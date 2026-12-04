"""OpenCode's free models are catalog models every workspace can run without a key or sign-in."""
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from chat.models import Conversation
from chat.views.predict import _create_request
from model.models import LLMConfig, Model
from model.opencode_catalog import (
    CATALOG_USERNAME, DEFAULT_MODEL_ID, DEFAULT_MODEL_NAME, FREE_MODELS, catalog_model_name, ensure_free_models,
)
from sandbox.models import Workspace, WorkspaceMembership
from sandbox.services.provider_keys import credentials_for_request, model_is_usable

User = get_user_model()


class OpencodeCatalogTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='oc-user', email='oc-user@example.com', password='pw-123456')
        self.workspace = Workspace.objects.create(name='WS', slug='oc-ws', owner=self.user)
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.user, role='owner')

    def test_free_models_exist_after_migrate_and_ensure_is_idempotent(self):
        names = {catalog_model_name(model_id) for model_id, _name, _ctx in FREE_MODELS}
        self.assertEqual(set(Model.objects.filter(name__in=names).values_list('name', flat=True)), names)
        ensure_free_models()
        ensure_free_models()
        self.assertEqual(Model.objects.filter(provider_name='opencode_sub', workspace=None).count(), len(names))
        default = Model.objects.get(name=DEFAULT_MODEL_NAME)
        self.assertEqual(default.external_model_id, DEFAULT_MODEL_ID)
        self.assertTrue(default.is_public and default.is_free_tier and default.is_external)
        self.assertIn('-byos-opencode-', DEFAULT_MODEL_NAME)
        self.assertTrue(LLMConfig.objects.filter(model=default).exists())
        author = User.objects.get(username=CATALOG_USERNAME)
        self.assertFalse(author.is_active)
        self.assertFalse(author.has_usable_password())

    def test_a_workspace_without_keys_can_list_and_run_them(self):
        default = Model.objects.get(name=DEFAULT_MODEL_NAME)
        self.assertTrue(model_is_usable(default, self.workspace))

        client = APIClient()
        client.force_authenticate(self.user)
        listed = client.get('/models/', HTTP_X_WORKSPACE_ID=str(self.workspace.pk)).data
        rows = listed.get('results', listed) if isinstance(listed, dict) else listed
        names = [row['name'] for row in rows]
        self.assertEqual(names[0], DEFAULT_MODEL_NAME)  # the default sits on top

        conversation = Conversation.objects.create(user=self.user, workspace=self.workspace)
        request = _create_request(default, conversation, self.user, None, {}, stream=True)
        self.assertTrue(request.uses_byok)  # never billed as a platform LLM
        self.assertEqual(request.provider, 'opencode_sub')
        self.assertEqual(credentials_for_request(default, request), ('', 'byos://opencode_sub'))

    def test_the_frontend_default_is_the_catalog_default(self):
        from pathlib import Path

        source = (Path(__file__).resolve().parents[3] / 'frontend/src/lib/default-models.ts').read_text()
        self.assertIn(f'export const DEFAULT_CHAT_MODEL = "{DEFAULT_MODEL_NAME}";', source)
