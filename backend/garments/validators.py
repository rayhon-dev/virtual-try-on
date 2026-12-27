"""Validation of what the garment studio sends (the record JSON and the cut-out picture).

Rules live here, in one place, so the API and the catalogue importer accept exactly the same things.
"""
import json
import re

from django.core.exceptions import ValidationError
from PIL import Image

SLUG_RE = re.compile(r'^[a-z0-9][a-z0-9-]{0,118}$')
MAX_RECORD_BYTES = 300_000
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_IMAGE_PIXELS = 25_000_000
ALLOWED_IMAGE_FORMATS = {'PNG', 'WEBP', 'JPEG'}
# keys the server owns: a client must not be able to set them through the record
SERVER_KEYS = {'image', 'imageBlob', 'imageDataUrl', 'isCustom', 'updatedAt'}
MAX_SIZE_VALUE_CM = 400


def parse_record(value):
    """The record arrives as a dict (JSON body) or as a JSON string (multipart form)."""
    if isinstance(value, (bytes, bytearray)):
        value = value.decode('utf-8', errors='strict')
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError as exc:
            raise ValidationError('The record is not valid JSON.') from exc
    if not isinstance(value, dict):
        raise ValidationError('The record must be a JSON object.')
    return value


def clean_record(value):
    """Returns the record without server-owned keys, after checking it is sane. Raises ValidationError."""
    record = parse_record(value)
    if len(json.dumps(record, separators=(',', ':')).encode('utf-8')) > MAX_RECORD_BYTES:
        raise ValidationError('The record is too large.')
    record = {k: v for k, v in record.items() if k not in SERVER_KEYS}

    slug = record.get('id')
    if not isinstance(slug, str) or not SLUG_RE.match(slug):
        raise ValidationError('"id" must be lowercase letters, digits and dashes (at most 119 characters).')
    name = record.get('name')
    if not isinstance(name, str) or not name.strip() or len(name) > 200:
        raise ValidationError('"name" is required (at most 200 characters).')

    sizes = record.get('sizes')
    if sizes is not None:
        if not isinstance(sizes, dict):
            raise ValidationError('"sizes" must be an object.')
        for label, row in sizes.items():
            if not isinstance(row, dict):
                raise ValidationError(f'Size "{label}" must be an object of measurements.')
            for field, number in row.items():
                if isinstance(number, bool) or not isinstance(number, (int, float)) or not 0 <= number <= MAX_SIZE_VALUE_CM:
                    raise ValidationError(f'Size "{label}", "{field}": must be a number from 0 to {MAX_SIZE_VALUE_CM} cm.')
        order = record.get('sizeOrder')
        if order is not None and (not isinstance(order, list) or not all(isinstance(x, str) and x in sizes for x in order)):
            raise ValidationError('"sizeOrder" must list only sizes that exist in "sizes".')
    return record


def validate_image(upload):
    """A real, reasonably small PNG/WebP/JPEG (the field already proves it is an image; this limits size and format)."""
    if upload.size > MAX_IMAGE_BYTES:
        raise ValidationError(f'The picture is larger than {MAX_IMAGE_BYTES // (1024 * 1024)} MB.')
    try:
        upload.seek(0)
        with Image.open(upload) as img:
            fmt, (w, h) = img.format, img.size
            img.verify()
    except Exception as exc:  # Pillow raises many error types for broken files
        raise ValidationError('The file is not a valid picture.') from exc
    finally:
        upload.seek(0)
    if fmt not in ALLOWED_IMAGE_FORMATS:
        raise ValidationError('Only PNG, WebP or JPEG pictures are accepted.')
    if w * h > MAX_IMAGE_PIXELS:
        raise ValidationError('The picture has too many pixels.')
    return upload
