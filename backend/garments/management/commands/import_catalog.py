"""
Imports garments into the database from JSON files:

  * the export of the old garment studio ("Export all garments for publishing" -> catalog-export.json, pictures inside
    as `imageDataUrl`), and
  * the built-in catalogue data/garments.json (pictures as file paths relative to the project folder).

Safe to run again: a garment with the same id is replaced. Usage:

    python manage.py import_catalog ~/Downloads/catalog-export.json ../data/garments.json [--dry-run]
"""
import base64
import binascii
import json
import re
from pathlib import Path

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.files.base import ContentFile
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from PIL import Image

from garments.models import Garment
from garments.serializers import apply_record
from garments.validators import MAX_IMAGE_BYTES, clean_record, validate_image

DATA_URL_RE = re.compile(r'^data:image/(png|webp|jpeg);base64,(.+)$', re.DOTALL)


class Command(BaseCommand):
    help = 'Import garments from a catalog-export.json or data/garments.json into the database.'

    def add_arguments(self, parser):
        parser.add_argument('files', nargs='+', help='JSON file(s) with a "garments" list')
        parser.add_argument('--root', default=str(settings.FRONTEND_DIR), help='Project folder that relative picture paths refer to')
        parser.add_argument('--hidden', action='store_true', help='Import as unpublished (visible to admins only)')
        parser.add_argument('--dry-run', action='store_true', help='Check everything, write nothing')

    def handle(self, *args, **opts):
        root = Path(opts['root']).resolve()
        added = replaced = 0
        problems = []
        for file in opts['files']:
            try:
                data = json.loads(Path(file).expanduser().read_text(encoding='utf-8'))
            except (OSError, ValueError) as exc:
                raise CommandError(f'Cannot read {file}: {exc}') from exc
            garments = data.get('garments') if isinstance(data, dict) else None
            if not isinstance(garments, list):
                raise CommandError(f'{file}: no "garments" list found.')
            for raw in garments:
                label = raw.get('id', '?') if isinstance(raw, dict) else '?'
                try:
                    status = self._import_one(raw, root, opts['hidden'], opts['dry_run'])
                except (ValidationError, ValueError, OSError) as exc:
                    problems.append(f'{label}: {"; ".join(getattr(exc, "messages", [str(exc)]))}')
                    continue
                added += status == 'added'
                replaced += status == 'replaced'
        self.stdout.write(self.style.SUCCESS(f'{"[dry run] " if opts["dry_run"] else ""}{added} added, {replaced} replaced.'))
        for p in problems:
            self.stderr.write(self.style.WARNING(f'skipped {p}'))
        if problems:
            raise CommandError(f'{len(problems)} garment(s) skipped, see above.')

    def _picture(self, raw, root, slug):
        """(ContentFile or None) from `imageDataUrl` or from a path inside the project folder."""
        data_url = raw.get('imageDataUrl')
        if data_url:
            m = DATA_URL_RE.match(data_url)
            if not m:
                raise ValueError('imageDataUrl is not a base64 PNG/WebP/JPEG data URL')
            try:
                payload = base64.b64decode(m.group(2), validate=False)
            except binascii.Error as exc:
                raise ValueError('imageDataUrl is not valid base64') from exc
        elif isinstance(raw.get('image'), str) and raw['image'] and not raw['image'].startswith(('http:', 'https:', 'blob:', 'data:')):
            path = (root / raw['image']).resolve()
            if root not in path.parents:
                raise ValueError('picture path leaves the project folder')
            if not path.is_file():
                raise ValueError(f'picture file not found: {raw["image"]}')
            if path.stat().st_size > MAX_IMAGE_BYTES:
                raise ValueError('picture file is too large')
            payload = path.read_bytes()
        else:
            return None
        if len(payload) > MAX_IMAGE_BYTES:
            raise ValueError('picture is too large')
        file = ContentFile(payload)
        validate_image(file)
        file.seek(0)
        with Image.open(file) as img:
            ext = {'PNG': 'png', 'WEBP': 'webp', 'JPEG': 'jpg'}[img.format]
        file.seek(0)
        file.name = f'{slug}.{ext}'
        return file

    def _import_one(self, raw, root, hidden, dry_run):
        if not isinstance(raw, dict):
            raise ValueError('entry is not an object')
        record = clean_record({k: v for k, v in raw.items() if k != 'imageDataUrl'})
        slug = record['id']
        picture = self._picture(raw, root, slug)
        exists = Garment.objects.filter(slug=slug).exists()
        if not dry_run:
            with transaction.atomic():
                garment = Garment.objects.filter(slug=slug).first() or Garment()
                apply_record(garment, record, picture)
                if hidden:
                    garment.is_published = False
                garment.save()
        return 'replaced' if exists else 'added'
