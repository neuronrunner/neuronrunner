from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("sandbox_app", "0005_single_project_per_conversation"),
    ]

    operations = [
        migrations.AlterField(
            model_name="sandbox",
            name="filesystem_path",
            field=models.CharField(
                blank=True,
                default="",
                help_text="Absolute project directory inside the shared /workspace filesystem or on a local computer.",
                max_length=512,
            ),
        ),
        migrations.AddField(
            model_name="sandbox",
            name="local_machine_id",
            field=models.CharField(
                blank=True,
                default="",
                help_text="Optional host identifier when runtime_kind is 'local'.",
                max_length=120,
            ),
        ),
        migrations.AddField(
            model_name="sandbox",
            name="runtime_kind",
            field=models.CharField(
                choices=[("cloud", "Cloud"), ("local", "Local Computer")],
                db_index=True,
                default="cloud",
                help_text="Whether this environment lives in a cloud/container workspace or on the user's local computer.",
                max_length=16,
            ),
        ),
    ]
