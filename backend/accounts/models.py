from django.conf import settings
from django.core.files.storage import FileSystemStorage
from django.db import models


def private_storage():
    """Avatars live outside MEDIA_ROOT, so no public URL exists for them (see AvatarView)."""
    return FileSystemStorage(location=settings.PRIVATE_MEDIA_ROOT)


def avatar_path(instance, filename):
    return f'avatars/user_{instance.user_id}/{filename}'


class Profile(models.Model):

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='profile')
    GENDERS = [('male', 'male'), ('female', 'female')]

    gender = models.CharField(max_length=10, choices=GENDERS, blank=True, default='')
    height_cm = models.FloatField(null=True, blank=True)
    measurements = models.JSONField(default=dict, blank=True)
    measurements_meta = models.JSONField(default=dict, blank=True)
    avatar = models.ImageField(upload_to=avatar_path, storage=private_storage, null=True, blank=True)
    avatar_meta = models.JSONField(default=dict, blank=True)
    avatar_updated_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f'Profile of {self.user}'
