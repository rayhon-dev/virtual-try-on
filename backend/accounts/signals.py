from django.conf import settings
from django.db.models.signals import post_delete, post_save
from django.dispatch import receiver

from .models import Profile


@receiver(post_save, sender=settings.AUTH_USER_MODEL)
def create_profile(sender, instance, created, **kwargs):
    if created:
        Profile.objects.get_or_create(user=instance)


@receiver(post_delete, sender=Profile)
def delete_avatar_file(sender, instance, **kwargs):
    """No orphaned personal pictures on disk after an account is deleted."""
    if instance.avatar:
        instance.avatar.delete(save=False)
