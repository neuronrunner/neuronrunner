from django.apps import AppConfig
from django.db.models.signals import post_migrate


class ModelConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "model"

    def ready(self):
        from model.opencode_catalog import ensure_free_models_after_migrate

        post_migrate.connect(ensure_free_models_after_migrate, sender=self, dispatch_uid="model-opencode-free-models")
