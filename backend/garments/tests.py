import tempfile

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.urls import reverse

from .models import Garment

User = get_user_model()

SAMPLE = {
    'id': 'green-hoodie', 'name': 'Green hoodie', 'category': 'tops', 'type': 'hoodie', 'gender': 'female',
    'designFit': 'relaxed', 'sleeveType': 'long', 'color': '#117744', 'renderMode': 'template',
    'refPose': {'width': 848, 'height': 1264, 'l11': {'x': 1, 'y': 2}}, 'anchors': {'a': 1},
    'sizes': {'S': {'chest': 100, 'length': 60}, 'M': {'chest': 106, 'length': 62}}, 'sizeOrder': ['S', 'M'],
}


class GarmentModelTests(TestCase):
    def test_record_roundtrip_keeps_everything_the_browser_stored(self):
        g = Garment(slug='green-hoodie', data=dict(SAMPLE))
        g.sync_columns_from_data()
        g.save()
        rec = Garment.objects.get(slug='green-hoodie').record()
        for key, value in SAMPLE.items():
            self.assertEqual(rec[key], value, key)
        self.assertEqual((g.type, g.design_fit, g.sleeve_type), ('hoodie', 'relaxed', 'long'))

    def test_columns_win_over_stale_data_after_an_admin_edit(self):
        g = Garment.objects.create(slug='x', name='Old', data={'name': 'Old', 'designFit': 'regular'})
        g.name, g.design_fit = 'Renamed in admin', 'oversized'
        g.save()
        rec = Garment.objects.get(slug='x').record()
        self.assertEqual((rec['name'], rec['designFit']), ('Renamed in admin', 'oversized'))

    def test_size_table_follows_the_chart_order(self):
        g = Garment(slug='s', data={'sizes': {'M': {'chest': 2}, 'S': {'chest': 1}}, 'sizeOrder': ['S', 'M']})
        self.assertEqual([label for label, _ in g.size_table()], ['S', 'M'])
        self.assertEqual(Garment(slug='e').size_table(), [])

    def test_image_url_is_added_to_the_record(self):
        g = Garment(slug='i', name='I')
        self.assertNotIn('image', g.record())
        self.assertEqual(g.record(image_url='/media/i.png')['image'], '/media/i.png')


@override_settings(MEDIA_ROOT=tempfile.mkdtemp())
class GarmentAdminTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_superuser('boss', 'boss@example.com', 'pw-for-tests-123')
        cls.user = User.objects.create_user('visitor', password='pw-for-tests-123')
        Garment.objects.create(slug='g1', name='Visible jacket', type='jacket', data={'sizes': {'M': {'chest': 100}}, 'sizeOrder': ['M']})

    def test_staff_sees_the_list_with_the_studio_link(self):
        self.client.force_login(self.admin)
        r = self.client.get(reverse('admin:garments_garment_changelist'))
        self.assertContains(r, 'Visible jacket')
        self.assertContains(r, '/admin.html')

    def test_staff_can_open_a_garment_and_sees_its_size_table(self):
        self.client.force_login(self.admin)
        g = Garment.objects.get(slug='g1')
        r = self.client.get(reverse('admin:garments_garment_change', args=[g.pk]))
        self.assertContains(r, 'chest')

    def test_normal_users_cannot_use_the_admin(self):
        self.client.force_login(self.user)
        r = self.client.get(reverse('admin:garments_garment_changelist'))
        self.assertEqual(r.status_code, 302)  # redirected to the admin login

    def test_unpublish_action(self):
        self.client.force_login(self.admin)
        g = Garment.objects.get(slug='g1')
        self.client.post(reverse('admin:garments_garment_changelist'), {'action': 'unpublish', '_selected_action': [g.pk]})
        g.refresh_from_db()
        self.assertFalse(g.is_published)
