from django.conf import settings
from django.core.files.storage import FileSystemStorage
from django.db import models


def private_storage():
    """Avatars live outside MEDIA_ROOT, so no public URL exists for them (see AvatarView)."""
    return FileSystemStorage(location=settings.PRIVATE_MEDIA_ROOT)


def avatar_path(instance, filename):
    return f'avatars/user_{instance.user_id}/{filename}'


class Profile(models.Model):
    """What the dressing room needs about one user: height, body measurements and the ready avatar picture.

    The user's ORIGINAL photos are never stored here: the avatar is made by hand in the Gemini chat and uploaded
    ready, and body measurements are computed in the browser from photos that are deleted right after.
    """

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='profile')
    GENDERS = [('male', 'male'), ('female', 'female')]

    gender = models.CharField(max_length=10, choices=GENDERS, blank=True, default='')
    height_cm = models.FloatField(null=True, blank=True)
    # {"chest": 92, "waist": 76, "hip": 98, "shoulder": 40, ...} in cm (same keys as js/core/storage.js; height is in height_cm)
    measurements = models.JSONField(default=dict, blank=True)
    # Where the numbers came from: {"source": "manual" | "photo", "confidence": {"chest": "medium", ...}, "updatedAt": iso}
    measurements_meta = models.JSONField(default=dict, blank=True)
    avatar = models.ImageField(upload_to=avatar_path, storage=private_storage, null=True, blank=True)
    # What the browser computed from the avatar (pose landmarks, pxPerCm, body outline...): saved so it need not be recomputed.
    avatar_meta = models.JSONField(default=dict, blank=True)
    avatar_updated_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f'Profile of {self.user}'
