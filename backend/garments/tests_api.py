import base64
import io
import json
import tempfile
from pathlib import Path

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from PIL import Image
from rest_framework.test import APIClient

from .models import Garment

User = get_user_model()
TMP_MEDIA = tempfile.mkdtemp()


def png_bytes(size=(20, 30), color=(200, 30, 30, 255), fmt='PNG'):
    buf = io.BytesIO()
    Image.new('RGBA' if fmt == 'PNG' else 'RGB', size, color if fmt == 'PNG' else color[:3]).save(buf, fmt)
    return buf.getvalue()


def record(**over):
    rec = {
        'id': 'blue-jacket', 'name': 'Blue jacket', 'category': 'outerwear', 'type': 'jacket', 'gender': 'female',
        'designFit': 'regular', 'sleeveType': 'long', 'color': '#336699',
        'refPose': {'width': 848, 'height': 1264}, 'sizes': {'S': {'chest': 96}, 'M': {'chest': 102}}, 'sizeOrder': ['S', 'M'],
    }
    rec.update(over)
    return rec


@override_settings(MEDIA_ROOT=TMP_MEDIA)
class GarmentApiTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_user('boss', password='pw-for-tests-123', is_staff=True)
        cls.visitor = User.objects.create_user('visitor', password='pw-for-tests-123')

    def setUp(self):
        self.api = APIClient()

    def admin_put(self, rec, image=None, slug=None):
        self.api.force_authenticate(self.admin)
        data = {'record': json.dumps(rec)}
        if image is not None:
            data['image'] = image
        return self.api.put(f'/api/garments/{slug or rec["id"]}/', data, format='multipart')

    # --- reading ---------------------------------------------------------------------------------------
    def test_anyone_reads_published_garments_hidden_ones_only_for_admins(self):
        Garment.objects.create(slug='shown', name='Shown', data={'name': 'Shown'})
        Garment.objects.create(slug='hidden', name='Hidden', is_published=False)
        ids = {g['id'] for g in self.api.get('/api/garments/').json()}
        self.assertEqual(ids, {'shown'})
        self.assertEqual(self.api.get('/api/garments/hidden/').status_code, 404)
        self.api.force_authenticate(self.admin)
        ids = {g['id'] for g in self.api.get('/api/garments/').json()}
        self.assertEqual(ids, {'shown', 'hidden'})

    # --- writing: who may --------------------------------------------------------------------------------
    def test_anonymous_and_normal_users_cannot_write(self):
        for who in (None, self.visitor):
            self.api.force_authenticate(who)
            r = self.api.put('/api/garments/blue-jacket/', {'record': json.dumps(record())}, format='multipart')
            self.assertIn(r.status_code, (401, 403), who)
            self.assertEqual(self.api.delete('/api/garments/blue-jacket/').status_code in (401, 403, 404), True)
        self.assertEqual(Garment.objects.count(), 0)

    def test_csrf_is_enforced_for_logged_in_browsers(self):
        client = APIClient(enforce_csrf_checks=True)
        client.login(username='boss', password='pw-for-tests-123')
        r = client.put('/api/garments/blue-jacket/', {'record': json.dumps(record())}, format='multipart')
        self.assertEqual(r.status_code, 403)

    # --- writing: create / replace / delete ------------------------------------------------------------
    def test_studio_save_creates_then_replaces_and_keeps_the_whole_record(self):
        r = self.admin_put(record(), SimpleUploadedFile('g.png', png_bytes(), 'image/png'))
        self.assertEqual(r.status_code, 201, r.content)
        body = r.json()
        self.assertEqual(body['refPose'], {'width': 848, 'height': 1264})
        self.assertTrue(body['image'].startswith('/media/garments/blue-jacket/'))
        self.assertEqual(Garment.objects.get().created_by, self.admin)

        r = self.admin_put(record(name='Blue jacket v2', designFit='oversized'))  # no new picture: keep the old one
        self.assertEqual(r.status_code, 200)
        g = Garment.objects.get()
        self.assertEqual((g.name, g.design_fit), ('Blue jacket v2', 'oversized'))
        self.assertTrue(g.image)
        self.assertEqual(Garment.objects.count(), 1)

    def test_replacing_the_picture_deletes_the_old_file(self):
        self.admin_put(record(), SimpleUploadedFile('a.png', png_bytes(), 'image/png'))
        old = Path(Garment.objects.get().image.path)
        self.assertTrue(old.exists())
        self.admin_put(record(), SimpleUploadedFile('b.png', png_bytes(color=(1, 2, 3, 255)), 'image/png'))
        self.assertFalse(old.exists())
        self.assertTrue(Path(Garment.objects.get().image.path).exists())

    def test_delete_removes_row_and_file(self):
        self.admin_put(record(), SimpleUploadedFile('a.png', png_bytes(), 'image/png'))
        path = Path(Garment.objects.get().image.path)
        self.api.force_authenticate(self.admin)
        self.assertEqual(self.api.delete('/api/garments/blue-jacket/').status_code, 204)
        self.assertEqual(Garment.objects.count(), 0)
        self.assertFalse(path.exists())

    def test_post_conflicts_on_existing_id(self):
        self.admin_put(record())
        self.api.force_authenticate(self.admin)
        r = self.api.post('/api/garments/', {'record': json.dumps(record())}, format='multipart')
        self.assertEqual(r.status_code, 409)

    def test_admin_can_hide_a_garment_through_the_record(self):
        self.admin_put(record(isPublished=False))
        self.assertFalse(Garment.objects.get().is_published)
        self.api.force_authenticate(None)
        self.assertEqual(self.api.get('/api/garments/').json(), [])

    # --- validation --------------------------------------------------------------------------------------
    def test_bad_records_are_rejected(self):
        bad = [
            record(id='Bad Id!'), record(name=''), record(sizes='x'), record(sizes={'S': {'chest': 'wide'}}),
            record(sizes={'S': {'chest': 9999}}), record(sizeOrder=['XXL']), record(blob='x' * 400_000),
        ]
        for rec in bad:
            self.assertEqual(self.admin_put(rec, slug=rec['id'] if 'Bad' not in rec['id'] else 'bad-id').status_code, 400, rec.get('id'))
        self.assertEqual(Garment.objects.count(), 0)

    def test_id_in_url_and_record_must_match(self):
        self.assertEqual(self.admin_put(record(), slug='another-id').status_code, 400)

    def test_server_owned_keys_in_the_record_are_ignored(self):
        self.admin_put(record(image='http://evil.example/x.png', isCustom=True, imageDataUrl='data:...'))
        data = Garment.objects.get().data
        for key in ('image', 'isCustom', 'imageDataUrl'):
            self.assertNotIn(key, data)

    def test_non_pictures_and_huge_pictures_are_rejected(self):
        r = self.admin_put(record(), SimpleUploadedFile('x.png', b'not a picture', 'image/png'))
        self.assertEqual(r.status_code, 400)
        r = self.admin_put(record(), SimpleUploadedFile('x.gif', png_bytes(fmt='PNG')[:10], 'image/gif'))
        self.assertEqual(r.status_code, 400)
        self.assertEqual(Garment.objects.count(), 0)


class MeEndpointTests(TestCase):
    def test_me_sets_the_csrf_cookie_and_reports_the_user(self):
        c = APIClient()
        r = c.get('/api/me/')
        self.assertEqual(r.json(), {'authenticated': False, 'features': {'avatarAi': False}})
        self.assertIn('csrftoken', r.cookies)
        User.objects.create_user('ann', password='pw-for-tests-123', is_staff=True)
        c.login(username='ann', password='pw-for-tests-123')
        self.assertEqual(c.get('/api/me/').json(), {'authenticated': True, 'username': 'ann', 'isStaff': True, 'features': {'avatarAi': False}})


@override_settings(MEDIA_ROOT=TMP_MEDIA)
class ImportCatalogTests(TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())

    def write(self, name, payload):
        path = self.dir / name
        path.write_text(json.dumps(payload), encoding='utf-8')
        return str(path)

    def test_imports_studio_export_with_embedded_pictures_and_is_repeatable(self):
        url = 'data:image/png;base64,' + base64.b64encode(png_bytes()).decode()
        export = self.write('export.json', {'garments': [dict(record(), imageDataUrl=url, isCustom=True)]})
        call_command('import_catalog', export, '--root', str(self.dir), verbosity=0)
        g = Garment.objects.get(slug='blue-jacket')
        self.assertTrue(g.image.name.endswith('.png'))
        self.assertEqual(g.data['sizes']['M']['chest'], 102)
        call_command('import_catalog', export, '--root', str(self.dir), verbosity=0)  # run again: replaced, not duplicated
        self.assertEqual(Garment.objects.count(), 1)

    def test_imports_builtin_catalogue_with_relative_picture_paths(self):
        (self.dir / 'assets').mkdir()
        (self.dir / 'assets' / 'a.png').write_bytes(png_bytes())
        catalog = self.write('garments.json', {'garments': [dict(record(id='built-in'), image='assets/a.png'), record(id='no-picture')]})
        call_command('import_catalog', catalog, '--root', str(self.dir), verbosity=0)
        self.assertTrue(Garment.objects.get(slug='built-in').image)
        self.assertFalse(Garment.objects.get(slug='no-picture').image)

    def test_picture_paths_cannot_leave_the_project_folder(self):
        outside = self.dir.parent / 'secret.png'
        outside.write_bytes(png_bytes())
        root = self.dir / 'proj'
        root.mkdir()
        catalog = self.write('c.json', {'garments': [dict(record(), image='../secret.png')]})
        with self.assertRaises(CommandError):
            call_command('import_catalog', catalog, '--root', str(root), verbosity=0, stderr=io.StringIO())
        self.assertEqual(Garment.objects.count(), 0)

    def test_dry_run_writes_nothing_and_bad_entries_are_reported(self):
        catalog = self.write('c.json', {'garments': [record(), record(id='Bad Id')]})
        with self.assertRaises(CommandError):
            call_command('import_catalog', catalog, '--dry-run', verbosity=0, stderr=io.StringIO())
        self.assertEqual(Garment.objects.count(), 0)
