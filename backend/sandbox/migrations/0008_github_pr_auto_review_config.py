from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion
import uuid


class Migration(migrations.Migration):

    dependencies = [
        ("sandbox_app", "0007_alter_sandbox_filesystem_path"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name="GitHubPRAutoReviewConfig",
            fields=[
                ("uuid", models.UUIDField(default=uuid.uuid4, editable=False, primary_key=True, serialize=False)),
                ("repo_full_name", models.CharField(db_index=True, help_text="Normalized lowercase GitHub repository slug in owner/repo format.", max_length=200)),
                ("enabled", models.BooleanField(default=False)),
                ("post_to_github", models.BooleanField(default=True, help_text="Post or update a single living summary comment and inline findings on GitHub PRs.")),
                ("review_on_push", models.BooleanField(default=True, help_text="Automatically re-review when new commits are pushed to an open PR.")),
                ("skip_drafts", models.BooleanField(default=True, help_text="Skip automated reviews while a pull request is marked as draft.")),
                ("allow_comment_commands", models.BooleanField(default=True, help_text="Trigger an automated re-review when a PR comment mentions @neuronrunner review.")),
                ("webhook_id", models.BigIntegerField(blank=True, null=True)),
                ("webhook_secret", models.TextField(default="", editable=False)),
                ("last_reviewed_pr", models.IntegerField(blank=True, null=True)),
                ("last_reviewed_at", models.DateTimeField(blank=True, null=True)),
                ("last_error", models.TextField(blank=True, default="")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("created_by", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="+", to=settings.AUTH_USER_MODEL)),
                ("workspace", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="pr_auto_review_configs", to="sandbox_app.workspace")),
            ],
            options={
                "ordering": ["-updated_at"],
                "constraints": [
                    models.UniqueConstraint(fields=("workspace", "repo_full_name"), name="unique_workspace_repo_pr_auto_review"),
                ],
            },
        ),
    ]
