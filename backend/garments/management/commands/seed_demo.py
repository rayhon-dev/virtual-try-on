"""
Loads the demo garments from backend/seed/ into the database (so a fresh copy of the project is not an empty dressing room).

    python manage.py seed_demo

Safe to run again: a garment with the same id is replaced. The seed is made with `export_catalog`.
"""
from django.conf import settings
from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError


class Command(BaseCommand):
    help = 'Load the demo garments from backend/seed/ into the database.'

    def handle(self, *args, **opts):
        seed = settings.BASE_DIR / 'seed' / 'garments.json'
        if not seed.is_file():
            raise CommandError(f'{seed} not found. Make it with `python manage.py export_catalog <ids>` first.')
        call_command('import_catalog', str(seed), '--root', str(settings.FRONTEND_DIR), stdout=self.stdout, stderr=self.stderr)
