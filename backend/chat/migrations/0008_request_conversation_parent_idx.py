from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('chat', '0007_conversationprovidersession_and_context_tokens'),
    ]

    operations = [
        migrations.AddIndex(
            model_name='request',
            index=models.Index(fields=['conversation', 'parent'], name='idx_request_conv_parent'),
        ),
    ]
