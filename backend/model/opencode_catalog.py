"""OpenCode's free models as catalog models every workspace can use without a key or a sign-in.

OpenCode (provider ``opencode_sub``) runs inside the workspace sandbox and its free models need no login,
so these rows are public and keyless: the model picker lists them for everyone and a chat runs them through
the sandbox CLI (``chat.services.byos_runner``). Models a workspace syncs from ``opencode models`` skip the
ids listed here, so a free model is never listed twice.
"""
from __future__ import annotations

import logging
import re

logger = logging.getLogger(__name__)

PROVIDER = 'opencode_sub'
CATALOG_USERNAME = 'neuronrunner-catalog'

# (OpenCode model id, display name, context length). The first one is the default chat model.
FREE_MODELS: tuple[tuple[str, str, int], ...] = (
    ('opencode/deepseek-v4.1-flash-free', 'DeepSeek V4.1 Flash', 1_048_576),
    ('opencode/big-pickle', 'Big Pickle', 200_000),
)

DEFAULT_MODEL_ID = FREE_MODELS[0][0]


def catalog_model_name(model_id: str) -> str:
    """`nr-byos-opencode-<id>`: the `-byos-opencode-` part lets the UI tell the agent from the name alone."""
    return f"nr-byos-opencode-{re.sub(r'[^a-z0-9]+', '-', model_id.lower()).strip('-')}"[:60]


DEFAULT_MODEL_NAME = catalog_model_name(DEFAULT_MODEL_ID)
FREE_MODEL_IDS = frozenset(model_id for model_id, _name, _ctx in FREE_MODELS)


def _catalog_author():
    from django.contrib.auth import get_user_model

    User = get_user_model()
    author, created = User.objects.get_or_create(
        username=CATALOG_USERNAME,
        defaults={'email': 'catalog@neuronrunner.invalid', 'is_active': False},
    )
    if created:
        author.set_unusable_password()
        author.save(update_fields=['password'])
    return author


def ensure_free_models() -> list:
    """Create or refresh the catalog rows (idempotent). Called after every migrate."""
    from model.models import LLMConfig, Model

    author = _catalog_author()
    rows = []
    # Created last-to-first: the list orders free models newest first, so the default ends up on top.
    for model_id, display_name, context_length in reversed(FREE_MODELS):
        model, _ = Model.objects.update_or_create(
            name=catalog_model_name(model_id),
            defaults={
                'author': author,
                'workspace': None,
                'provider_key': None,
                'display_name': display_name,
                'description': f'{display_name}, free through OpenCode in your sandbox.',
                'model_type': 'text',
                'runner': Model.RUNNER_TENSORRT_LLM,
                'source': Model.SOURCE_EXTERNAL,
                'status': Model.STATUS_ACTIVE,
                'status_message': 'Ready',
                'is_external': True,
                'is_public': True,
                'is_free_tier': True,
                'is_reasoning': False,
                'supports_vision': False,
                'provider_name': PROVIDER,
                'external_url': '',
                'external_model_id': model_id,
                'context_length': context_length,
            },
        )
        LLMConfig.objects.update_or_create(
            model=model,
            defaults={'context_length': context_length, 'max_tokens': 16384, 'default_temperature': 0.7},
        )
        rows.append(model)
    return rows


def ensure_free_models_after_migrate(sender, **kwargs):
    try:
        ensure_free_models()
    except Exception:  # noqa: BLE001 - a catalog refresh must never break migrate
        logger.exception('Could not create the OpenCode free models')
