"""
Writes garments from the database into the seed folder, so they can be committed and loaded on another computer
with `python manage.py seed_demo`.

  backend/seed/garments.json          the garment records ("image" = path of the picture, relative to the project folder)
  backend/seed/images/<id>.<ext>      the cut-out pictures

Usage (from the backend folder):

    python manage.py export_catalog black-puffer-jacket pink-knit-crewneck-sweater
    python manage.py export_catalog --all

Only published garments are exported. Nothing about users is written. An existing seed folder is replaced.
"""
import json
import shutil

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from garments.models import Garment

SEED_DIR = settings.BASE_DIR / 'seed'


class Command(BaseCommand):
    help = 'Export garments (record + picture) to backend/seed/ for `seed_demo`.'

    def add_arguments(self, parser):
        parser.add_argument('slugs', nargs='*', help='garment ids to export')
        parser.add_argument('--all', action='store_true', help='export every published garment')

    def handle(self, *args, **opts):
        if not opts['all'] and not opts['slugs']:
            raise CommandError('Give garment ids, or --all.')
        qs = Garment.objects.filter(is_published=True)
        if not opts['all']:
            found = {g.slug: g for g in qs.filter(slug__in=opts['slugs'])}
            missing = [s for s in opts['slugs'] if s not in found]
            if missing:
                raise CommandError(f'Not found (or not published): {", ".join(missing)}')
            garments = [found[s] for s in opts['slugs']]
        else:
            garments = list(qs.order_by('slug'))
        if not garments:
            raise CommandError('No garments to export.')

        if SEED_DIR.exists():
            shutil.rmtree(SEED_DIR)
        (SEED_DIR / 'images').mkdir(parents=True)
        records = []
        for g in garments:
            if not g.image:
                raise CommandError(f'{g.slug} has no picture.')
            ext = g.image.name.rsplit('.', 1)[-1].lower()
            target = SEED_DIR / 'images' / f'{g.slug}.{ext}'
            with g.image.open('rb') as src, open(target, 'wb') as dst:
                shutil.copyfileobj(src, dst)
            rel = target.relative_to(settings.FRONTEND_DIR).as_posix()
            records.append(g.record(image_url=rel))
        (SEED_DIR / 'garments.json').write_text(json.dumps({'garments': records}, ensure_ascii=False, indent=1), encoding='utf-8')
        self.stdout.write(self.style.SUCCESS(f'Exported {len(records)} garment(s) to {SEED_DIR}.'))
