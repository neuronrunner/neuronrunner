from django.db import migrations


def keep_latest_project_link(apps, schema_editor):
    """A chat sent from several projects was listed under all of them; keep the latest."""
    Sandbox = apps.get_model('sandbox_app', 'Sandbox')
    Link = Sandbox.conversations.through

    latest = {}
    for link_id, conversation_id, sandbox_id in Link.objects.order_by('id').values_list('id', 'conversation_id', 'sandbox_id'):
        latest[conversation_id] = (link_id, sandbox_id)

    stale = Link.objects.exclude(id__in=[link_id for link_id, _ in latest.values()])
    stale.delete()

    owners = Sandbox.objects.filter(conversation__isnull=False).values_list('pk', 'conversation_id')
    for sandbox_pk, conversation_id in owners:
        kept = latest.get(conversation_id)
        if kept and kept[1] != sandbox_pk:
            Sandbox.objects.filter(pk=sandbox_pk).update(conversation=None)


class Migration(migrations.Migration):

    dependencies = [
        ('sandbox_app', '0004_sandbox_environment_fields_and_scoped_secrets'),
    ]

    operations = [
        migrations.RunPython(keep_latest_project_link, migrations.RunPython.noop),
    ]
