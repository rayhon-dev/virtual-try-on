from django.apps import AppConfig


class GarmentsConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'garments'

    def ready(self):
        from . import signals  # noqa: F401
