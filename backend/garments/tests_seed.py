import tempfile

from django.core.management import call_command
from django.test import TestCase, override_settings

from .models import Garment

TMP_MEDIA = tempfile.mkdtemp()


@override_settings(MEDIA_ROOT=TMP_MEDIA)
class SeedDemoTests(TestCase):
    """The committed backend/seed/ must stay loadable: a fresh copy of the project depends on it."""

    def test_seed_loads_two_women_and_two_men_with_pictures(self):
        call_command('seed_demo', verbosity=0)
        self.assertEqual(Garment.objects.count(), 4)
        self.assertEqual(Garment.objects.filter(gender='female').count(), 2)
        self.assertEqual(Garment.objects.filter(gender='male').count(), 2)
        for g in Garment.objects.all():
            self.assertTrue(g.image, g.slug)
            self.assertTrue(g.data.get('refPose') and g.data.get('anchors'), g.slug)
            self.assertTrue(g.is_published, g.slug)

    def test_seed_can_run_twice(self):
        call_command('seed_demo', verbosity=0)
        call_command('seed_demo', verbosity=0)
        self.assertEqual(Garment.objects.count(), 4)
