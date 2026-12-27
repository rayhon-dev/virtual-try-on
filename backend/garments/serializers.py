from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import serializers

from .models import Garment
from .validators import clean_record, validate_image


class GarmentWriteSerializer(serializers.Serializer):
    """Input of the studio: `record` (the whole garment object, JSON or JSON string) and an optional `image` file."""

    record = serializers.JSONField(binary=False)
    image = serializers.ImageField(required=False, allow_null=True)

    def validate_record(self, value):
        try:
            return clean_record(value)
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.messages) from exc

    def validate_image(self, value):
        if value is None:
            return value
        try:
            return validate_image(value)
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.messages) from exc


def garment_to_json(garment, include_admin_fields=False):
    """What the browser reads: the stored record, plus the picture URL (and `isPublished` for admins)."""
    rec = garment.record()
    if include_admin_fields:
        rec['isPublished'] = garment.is_published
    return rec


def apply_record(garment, record, image=None):
    """Copies a validated record (and optional new picture) onto a Garment instance (does not save)."""
    record = dict(record)
    published = record.pop('isPublished', None)
    garment.data = record
    garment.slug = record['id']
    garment.sync_columns_from_data()
    if published is not None:
        garment.is_published = bool(published)
    if image is not None:
        if garment.image:
            garment.image.delete(save=False)  # do not leave the replaced picture on disk
        garment.image = image
    return garment
