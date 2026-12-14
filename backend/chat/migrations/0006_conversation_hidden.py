from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("chat", "0005_conversation_worktree_path"),
    ]

    operations = [
        migrations.AddField(
            model_name="conversation",
            name="hidden",
            field=models.BooleanField(
                default=False,
                help_text="Background agent run (e.g. an Issues/Pull Requests AI action) that is kept out of the chat history list",
            ),
        ),
    ]
