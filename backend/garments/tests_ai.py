import io
import json
import urllib.error
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

URL = '/api/ai/gemini/'
User = get_user_model()
GOOD = {'model': 'gemini-flash-lite-latest', 'schema': {'type': 'OBJECT'},
        'parts': [{'text': 'describe'}, {'inline_data': {'mime_type': 'image/jpeg', 'data': 'QUJD'}}]}


class FakeResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def staff_client():
    User.objects.create_user('boss', password='pw-Boss-12345', is_staff=True)
    c = APIClient()
    c.login(username='boss', password='pw-Boss-12345')
    return c


@override_settings(GEMINI_API_KEY='SECRET-KEY-123')
class GeminiProxyTests(TestCase):
    def setUp(self):
        cache.clear()

    def test_only_staff_may_use_it(self):
        self.assertEqual(APIClient().post(URL, GOOD, format='json').status_code, 403)
        User.objects.create_user('ann', password='pw-Ann-12345')
        c = APIClient()
        c.login(username='ann', password='pw-Ann-12345')
        self.assertEqual(c.post(URL, GOOD, format='json').status_code, 403)

    @override_settings(GEMINI_API_KEY='')
    def test_without_key_says_how_to_set_it_up(self):
        r = staff_client().post(URL, GOOD, format='json')
        self.assertEqual(r.status_code, 501)
        self.assertIn('backend/.env', r.json()['detail'])

    def test_forwards_to_google_with_the_key_in_a_header_only(self):
        answer = {'candidates': [{'content': {'parts': [{'text': '{"a":1}'}]}}]}
        with mock.patch('urllib.request.urlopen', return_value=FakeResponse(json.dumps(answer).encode())) as m:
            r = staff_client().post(URL, GOOD, format='json')
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), answer)
        req = m.call_args[0][0]
        self.assertIn('gemini-flash-lite-latest:generateContent', req.full_url)
        self.assertNotIn('SECRET-KEY-123', req.full_url)
        self.assertEqual(req.get_header('X-goog-api-key'), 'SECRET-KEY-123')
        sent = json.loads(req.data)
        self.assertEqual(sent['generationConfig']['responseSchema'], {'type': 'OBJECT'})

    def test_rejects_unknown_model_bad_parts_and_big_pictures(self):
        c = staff_client()
        self.assertEqual(c.post(URL, {**GOOD, 'model': 'gemini-ultra-paid'}, format='json').status_code, 400)
        self.assertEqual(c.post(URL, {**GOOD, 'parts': [{'file_data': {}}]}, format='json').status_code, 400)
        self.assertEqual(c.post(URL, {**GOOD, 'parts': [{'inline_data': {'mime_type': 'text/html', 'data': 'x'}}]}, format='json').status_code, 400)
        big = {'inline_data': {'mime_type': 'image/png', 'data': 'A' * (8 * 1024 * 1024 + 1)}}
        self.assertEqual(c.post(URL, {**GOOD, 'parts': [big]}, format='json').status_code, 400)
        self.assertEqual(c.post(URL, {**GOOD, 'schema': 'nope'}, format='json').status_code, 400)

    def test_google_errors_keep_their_code_and_never_leak_the_key(self):
        err = urllib.error.HTTPError('u', 503, 'busy', {}, io.BytesIO(b'overloaded SECRET-KEY-123'))
        with mock.patch('urllib.request.urlopen', side_effect=err):
            r = staff_client().post(URL, GOOD, format='json')
        self.assertEqual(r.status_code, 503)
        self.assertTrue(r.json()['detail'].startswith('Gemini 503:'))
        self.assertNotIn('SECRET-KEY-123', r.json()['detail'])

    def test_network_failure_is_a_504(self):
        with mock.patch('urllib.request.urlopen', side_effect=urllib.error.URLError('down')):
            r = staff_client().post(URL, GOOD, format='json')
        self.assertEqual(r.status_code, 504)
        self.assertTrue(r.json()['detail'].startswith('Gemini 504'))
