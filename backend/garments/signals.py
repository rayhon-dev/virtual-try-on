from django.db.models.signals import post_delete
from django.dispatch import receiver

from .models import Garment


@receiver(post_delete, sender=Garment)
def delete_garment_picture(sender, instance, **kwargs):
    """Removing a garment (API or admin) removes its picture file too."""
    if instance.image:
        instance.image.delete(save=False)
