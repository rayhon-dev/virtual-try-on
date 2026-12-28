from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.urls import reverse

from .models import Profile

User = get_user_model()


class ProfileTests(TestCase):
    def test_every_new_user_gets_an_empty_profile(self):
        u = User.objects.create_user('ann', password='pw-for-tests-123')
        self.assertTrue(Profile.objects.filter(user=u).exists())
        self.assertEqual(u.profile.measurements, {})
        self.assertFalse(u.profile.avatar)

    def test_profile_is_deleted_with_the_user(self):
        u = User.objects.create_user('bob', password='pw-for-tests-123')
        u.delete()
        self.assertEqual(Profile.objects.count(), 0)

    def test_user_admin_page_shows_the_profile(self):
        boss = User.objects.create_superuser('boss', 'b@example.com', 'pw-for-tests-123')
        u = User.objects.create_user('cara', password='pw-for-tests-123')
        self.client.force_login(boss)
        r = self.client.get(reverse('admin:auth_user_change', args=[u.pk]))
        self.assertContains(r, 'height_cm')


class AuthApiTests(TestCase):
    def setUp(self):
        from rest_framework.test import APIClient
        self.api = APIClient()

    def test_register_logs_in_and_creates_a_profile(self):
        r = self.api.post('/api/auth/register/', {'username': 'new.user', 'password': 'a-long-unusual-pass-77'}, format='json')
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(r.json(), {'authenticated': True, 'username': 'new.user', 'isStaff': False, 'features': {'avatarAi': False}})
        self.assertTrue(Profile.objects.filter(user__username='new.user').exists())
        self.assertTrue(self.api.get('/api/me/').json()['authenticated'])

    def test_register_rejects_bad_input(self):
        User.objects.create_user('Taken', password='pw-for-tests-123')
        cases = [
            ({'username': 'ab', 'password': 'a-long-unusual-pass-77'}, 'Username'),
            ({'username': 'bad name!', 'password': 'a-long-unusual-pass-77'}, 'Username'),
            ({'username': 'fine', 'password': '123'}, 'short'),
            ({'username': 'fine', 'password': 'password'}, 'common'),
            ({'username': 'taken', 'password': 'a-long-unusual-pass-77'}, 'taken'),  # case-insensitive
        ]
        for body, word in cases:
            r = self.api.post('/api/auth/register/', body, format='json')
            self.assertEqual(r.status_code, 400, body)
            self.assertIn(word.lower(), r.json()['detail'].lower(), body)

    def test_login_logout_and_wrong_password(self):
        User.objects.create_user('ann', password='pw-for-tests-123')
        bad = self.api.post('/api/auth/login/', {'username': 'ann', 'password': 'nope'}, format='json')
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(self.api.post('/api/auth/login/', {'username': 'nobody', 'password': 'x'}, format='json').json(), bad.json())
        ok = self.api.post('/api/auth/login/', {'username': 'ann', 'password': 'pw-for-tests-123'}, format='json')
        self.assertEqual(ok.json()['username'], 'ann')
        self.assertEqual(self.api.post('/api/auth/logout/').json(), {'authenticated': False, 'features': {'avatarAi': False}})
        self.assertFalse(self.api.get('/api/me/').json()['authenticated'])

    def test_login_is_rate_limited(self):
        from unittest import mock

        from rest_framework.throttling import ScopedRateThrottle

        class DictCache:
            """Keeps the throttle history in a plain dict: no expiry, so the test cannot depend on the machine's clock."""
            def __init__(self):
                self.data = {}

            def get(self, key, default=None):
                return self.data.get(key, default)

            def set(self, key, value, timeout=None):
                self.data[key] = value

        with mock.patch.object(ScopedRateThrottle, 'cache', DictCache()), \
                mock.patch.object(ScopedRateThrottle, 'timer', staticmethod(lambda: 1000.0)):
            codes = [self.api.post('/api/auth/login/', {'username': 'x', 'password': 'y'}, format='json').status_code for _ in range(25)]
        self.assertEqual(codes[:20], [400] * 20)
        self.assertEqual(set(codes[20:]), {429})


@override_settings(DEBUG=True)
class FrontendServingTests(TestCase):
    def test_pages_and_assets_are_served_and_the_backend_folder_is_not(self):
        self.assertEqual(self.client.get('/').status_code, 200)
        self.assertEqual(self.client.get('/dressing.html').status_code, 200)
        self.assertEqual(self.client.get('/login.html').status_code, 200)
        self.assertEqual(self.client.get('/profile.html').status_code, 200)
        self.assertEqual(self.client.get('/dressing.html')['X-Frame-Options'], 'SAMEORIGIN')   # same-site frames only (try-on test grid)
        self.assertEqual(self.client.get('/js/core/api.js').status_code, 200)
        for path in ('/backend/db.sqlite3', '/backend/.env', '/.git/config', '/js/../backend/manage.py', '/README.md', '/nope.html'):
            self.assertEqual(self.client.get(path).status_code, 404, path)

    def test_studio_page_is_for_admins_only(self):
        r = self.client.get('/admin.html')
        self.assertEqual(r.status_code, 302)
        self.assertTrue(r['Location'].startswith('/login.html'))
        self.client.force_login(User.objects.create_user('visitor', password='pw-for-tests-123'))
        r = self.client.get('/admin.html')   # an ordinary user gets an explanation, never a redirect loop
        self.assertEqual(r.status_code, 403)
        self.assertContains(r, 'Admins only', status_code=403)
        self.client.force_login(User.objects.create_user('boss', password='pw-for-tests-123', is_staff=True))
        self.assertEqual(self.client.get('/admin.html').status_code, 200)


class FrontendProductionTests(TestCase):
    def test_dev_only_folders_are_not_served_without_debug(self):
        self.assertEqual(self.client.get('/tests/tryon-grid.html').status_code, 404)
        self.assertEqual(self.client.get('/tools/export-garments.html').status_code, 404)


# ------------------------------------------------------------------ profile + avatar API
import os
import shutil
import tempfile
from io import BytesIO

from django.core.files.storage import FileSystemStorage
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image
from rest_framework.test import APIClient


def png_bytes(size=(300, 400), color=(200, 120, 120), text=None):
    buf = BytesIO()
    info = None
    if text:
        from PIL.PngImagePlugin import PngInfo
        info = PngInfo()
        info.add_text('secret', text)
    Image.new('RGB', size, color).save(buf, format='PNG', pnginfo=info)
    return buf.getvalue()


class ProfileApiTests(TestCase):
    def setUp(self):
        self.api = APIClient()
        self.user = User.objects.create_user('ann', password='pw-for-tests-123')
        self.api.force_login(self.user)

    def test_anonymous_is_refused(self):
        anon = APIClient()
        for method, url in [('get', '/api/me/profile/'), ('patch', '/api/me/profile/'), ('get', '/api/me/avatar/'), ('put', '/api/me/avatar/'), ('delete', '/api/me/avatar/')]:
            self.assertEqual(getattr(anon, method)(url).status_code, 403, (method, url))

    def test_new_profile_is_empty(self):
        self.assertEqual(self.api.get('/api/me/profile/').json(),
                         {'gender': '', 'measurements': {}, 'measurementsMeta': {}, 'avatar': None})

    def test_patch_measurements_height_gender_and_removal(self):
        r = self.api.patch('/api/me/profile/', {'gender': 'female', 'measurements': {'height': 168.04, 'chest': 90, 'waist': 72}}, format='json')
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(body['gender'], 'female')
        self.assertEqual(body['measurements'], {'height': 168.0, 'chest': 90.0, 'waist': 72.0})
        self.user.profile.refresh_from_db()
        self.assertEqual(self.user.profile.height_cm, 168.0)          # height has its own column
        self.assertNotIn('height', self.user.profile.measurements)
        self.assertEqual(body['measurementsMeta']['source'], 'manual')
        # only the sent keys change; null removes one
        r = self.api.patch('/api/me/profile/', {'measurements': {'waist': None, 'hip': 96}}, format='json')
        self.assertEqual(r.json()['measurements'], {'height': 168.0, 'chest': 90.0, 'hip': 96.0})

    def test_rejects_bad_values(self):
        bad = [
            {'measurements': {'chest': 5}}, {'measurements': {'chest': 'wide'}}, {'measurements': {'chest': True}},
            {'measurements': {'height': 300}}, {'measurements': {'bicep': 30}}, {'measurements': [1, 2]},
            {'gender': 'robot'}, {'measurementsMeta': {'source': 'guess'}},
            {'measurementsMeta': {'confidence': {'chest': 'certain'}}}, {'measurementsMeta': {'confidence': {'nose': 'low'}}},
        ]
        for body in bad:
            r = self.api.patch('/api/me/profile/', body, format='json')
            self.assertEqual(r.status_code, 400, body)
        self.assertEqual(self.api.get('/api/me/profile/').json()['measurements'], {})   # nothing half-saved

    def test_photo_estimate_keeps_confidence_and_a_manual_edit_drops_it(self):
        photo = {'measurements': {'chest': 94, 'waist': 78}, 'measurementsMeta': {'source': 'photo', 'confidence': {'chest': 'high', 'waist': 'low'}}}
        meta = self.api.patch('/api/me/profile/', photo, format='json').json()['measurementsMeta']
        self.assertEqual(meta['source'], 'photo')
        self.assertEqual(meta['confidence'], {'chest': 'high', 'waist': 'low'})
        meta = self.api.patch('/api/me/profile/', {'measurements': {'waist': 80}}, format='json').json()['measurementsMeta']
        self.assertEqual(meta['source'], 'manual')
        self.assertEqual(meta['confidence'], {'chest': 'high'})        # the typed value lost its estimate confidence

    def test_users_only_see_their_own_profile(self):
        self.api.patch('/api/me/profile/', {'measurements': {'chest': 99}}, format='json')
        other = APIClient()
        other.force_login(User.objects.create_user('bob', password='pw-for-tests-123'))
        self.assertEqual(other.get('/api/me/profile/').json()['measurements'], {})


class AvatarApiTests(TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.field = Profile._meta.get_field('avatar')
        self.real_storage = self.field.storage
        self.field.storage = FileSystemStorage(location=self.tmp)     # tests never touch the real private_media folder
        self.api = APIClient()
        self.user = User.objects.create_user('ann', password='pw-for-tests-123')
        self.api.force_login(self.user)

    def tearDown(self):
        self.field.storage = self.real_storage
        shutil.rmtree(self.tmp, ignore_errors=True)

    def upload(self, data, name='me.png', meta=None, client=None):
        body = {'image': SimpleUploadedFile(name, data, content_type='image/png')}
        if meta is not None:
            body['meta'] = meta
        return (client or self.api).put('/api/me/avatar/', body, format='multipart')

    def files(self):
        return [os.path.join(d, f) for d, _, fs in os.walk(self.tmp) for f in fs]

    def test_upload_read_back_and_metadata_is_stripped(self):
        r = self.upload(png_bytes(text='gps=41.3,69.2'), meta='{"pxPerCm": 4.2}')
        self.assertEqual(r.status_code, 200, r.content)
        avatar = r.json()['avatar']
        self.assertTrue(avatar['url'].startswith('/api/me/avatar/?v='))
        self.assertEqual(avatar['meta'], {'pxPerCm': 4.2})
        got = self.api.get('/api/me/avatar/')
        self.assertEqual(got.status_code, 200)
        self.assertEqual(got['Content-Type'], 'image/png')
        self.assertIn('private', got['Cache-Control'])
        data = b''.join(got.streaming_content)
        with Image.open(BytesIO(data)) as img:
            self.assertEqual(img.size, (300, 400))
            self.assertNotIn('secret', img.info)                          # text chunks / EXIF do not survive

    def test_a_large_picture_is_scaled_down(self):
        self.upload(png_bytes(size=(3000, 1500)))
        data = b''.join(self.api.get('/api/me/avatar/').streaming_content)
        with Image.open(BytesIO(data)) as img:
            self.assertEqual(max(img.size), 2048)

    def test_bad_uploads_are_refused(self):
        self.assertEqual(self.api.put('/api/me/avatar/', {}, format='multipart').status_code, 400)           # no field
        self.assertEqual(self.upload(b'not a picture').status_code, 400)
        self.assertEqual(self.upload(png_bytes(size=(100, 120))).status_code, 400)                          # too small
        self.assertEqual(self.upload(png_bytes(), meta='{broken').status_code, 400)
        self.assertEqual(self.upload(png_bytes(), meta='[1]').status_code, 400)
        self.assertEqual(self.upload(png_bytes(), meta='{"x": "%s"}' % ('a' * 200_000)).status_code, 400)  # meta too large
        self.assertEqual(self.files(), [])
        self.assertEqual(self.api.get('/api/me/avatar/').status_code, 404)

    def test_replacing_and_deleting_leave_no_old_files(self):
        self.upload(png_bytes(color=(1, 2, 3)))
        first = self.files()
        self.assertEqual(len(first), 1)
        self.upload(png_bytes(color=(9, 9, 9)))
        self.assertEqual(len(self.files()), 1)
        r = self.api.delete('/api/me/avatar/')
        self.assertEqual(r.status_code, 200)
        self.assertIsNone(r.json()['avatar'])
        self.assertEqual(self.files(), [])

    def test_avatar_is_private(self):
        self.upload(png_bytes())
        path = self.files()[0]
        from django.conf import settings
        self.assertFalse(path.startswith(str(settings.MEDIA_ROOT)))      # not in the publicly served folder
        other = APIClient()
        other.force_login(User.objects.create_user('bob', password='pw-for-tests-123'))
        self.assertEqual(other.get('/api/me/avatar/').status_code, 404)  # bob sees his own (none), never ann's
        self.assertEqual(self.client.get('/media/avatars/user_%d/avatar.png' % self.user.pk).status_code, 404)

    def test_deleting_the_account_deletes_the_picture(self):
        self.upload(png_bytes())
        self.assertEqual(len(self.files()), 1)
        self.user.delete()
        self.assertEqual(self.files(), [])

    def test_uploads_are_rate_limited(self):
        from unittest import mock

        from rest_framework.throttling import ScopedRateThrottle

        class DictCache:
            def __init__(self):
                self.data = {}

            def get(self, key, default=None):
                return self.data.get(key, default)

            def set(self, key, value, timeout=None):
                self.data[key] = value

        with mock.patch.object(ScopedRateThrottle, 'cache', DictCache()), mock.patch.object(ScopedRateThrottle, 'timer', staticmethod(lambda: 1000.0)):
            codes = [self.api.put('/api/me/avatar/', {}, format='multipart').status_code for _ in range(32)]
            read = self.api.get('/api/me/avatar/').status_code
        self.assertEqual(codes[:30], [400] * 30)
        self.assertEqual(set(codes[30:]), {429})
        self.assertEqual(read, 404)                                      # reading is never limited
