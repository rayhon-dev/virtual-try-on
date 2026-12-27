"""What a user may put in their profile. One place, so the API and (later) other entry points accept the same things."""
import json
from io import BytesIO

from django.core.exceptions import ValidationError
from PIL import Image, ImageOps

# Same keys and limits as MEASUREMENT_FIELDS in js/core/storage.js (cm). "height" is stored in Profile.height_cm.
MEASUREMENT_RANGES = {
    'height': (140, 210), 'chest': (70, 150), 'waist': (55, 150), 'hip': (70, 160), 'shoulder': (30, 60),
    'armLength': (45, 75), 'torsoLength': (40, 80), 'thigh': (35, 90), 'inseam': (60, 100),
}
GENDERS = ('male', 'female')
SOURCES = ('manual', 'photo')
CONFIDENCE = ('low', 'medium', 'high')
MAX_META_BYTES = 100_000
MIN_AVATAR_SIDE = 256
MAX_AVATAR_SIDE = 2048


def clean_measurements(value):
    """{key: number | null}. Returns {key: rounded number | None}; None means "remove this value". Raises ValidationError."""
    if not isinstance(value, dict):
        raise ValidationError('"measurements" must be an object.')
    out = {}
    for key, number in value.items():
        if key not in MEASUREMENT_RANGES:
            raise ValidationError(f'Unknown measurement "{key}".')
        if number is None or number == '':
            out[key] = None
            continue
        lo, hi = MEASUREMENT_RANGES[key]
        if isinstance(number, bool) or not isinstance(number, (int, float)) or not lo <= number <= hi:
            raise ValidationError(f'"{key}" must be a number from {lo} to {hi} cm.')
        out[key] = round(float(number), 1)
    return out


def clean_measurements_meta(value):
    """{"source": "manual"|"photo", "confidence": {key: "low"|"medium"|"high"}}"""
    if not isinstance(value, dict):
        raise ValidationError('"measurementsMeta" must be an object.')
    out = {}
    if 'source' in value:
        if value['source'] not in SOURCES:
            raise ValidationError('"source" must be "manual" or "photo".')
        out['source'] = value['source']
    if 'confidence' in value:
        conf = value['confidence']
        if not isinstance(conf, dict) or any(k not in MEASUREMENT_RANGES or v not in CONFIDENCE for k, v in conf.items()):
            raise ValidationError('"confidence" must map measurement names to low / medium / high.')
        out['confidence'] = dict(conf)
    return out


def clean_avatar_meta(value):
    """What the browser computed from the avatar (landmarks, scale ...): any JSON object, but small."""
    if value in (None, ''):
        return {}
    if isinstance(value, (bytes, bytearray)):
        value = value.decode('utf-8', errors='strict')
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError as exc:
            raise ValidationError('The avatar meta is not valid JSON.') from exc
    if not isinstance(value, dict):
        raise ValidationError('The avatar meta must be a JSON object.')
    if len(json.dumps(value, separators=(',', ':')).encode('utf-8')) > MAX_META_BYTES:
        raise ValidationError('The avatar meta is too large.')
    return value


def normalise_avatar(upload):
    """Re-encodes the uploaded picture as a clean PNG: straightens EXIF rotation, drops all metadata (GPS, camera ...) and
    limits the size. Returns the PNG bytes. The upload itself must already have passed garments.validators.validate_image."""
    upload.seek(0)
    with Image.open(upload) as img:
        img = ImageOps.exif_transpose(img)
        w, h = img.size
        if min(w, h) < MIN_AVATAR_SIDE:
            raise ValidationError(f'The avatar is too small: the shorter side must be at least {MIN_AVATAR_SIDE} px.')
        if max(w, h) > MAX_AVATAR_SIDE:
            img.thumbnail((MAX_AVATAR_SIDE, MAX_AVATAR_SIDE), Image.LANCZOS)
        img = img.convert('RGBA' if 'A' in img.getbands() else 'RGB')
        buf = BytesIO()
        img.save(buf, format='PNG', optimize=True)   # a fresh file: no EXIF / ICC / text chunks survive
    return buf.getvalue()
