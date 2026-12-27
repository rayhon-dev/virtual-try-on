"""
Gemini proxy: the browser asks OUR server, the server asks Google with the key from backend/.env.

Python analogy: a thin FastAPI route that forwards a request and adds the secret header; the key never reaches the browser.
Only staff may use it (they add garments), and each user is rate-limited, so the free quota cannot be burned by visitors.
The prompt and the JSON schema stay in js/core/garmentAI.js (one place); this view only checks that the request is
small and well-formed and that the model is on the allow-list.
"""
import json
import urllib.error
import urllib.request

from django.conf import settings
from rest_framework.permissions import IsAdminUser
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent'
# Same list as GEMINI_MODELS in js/core/garmentAI.js. Anything else is refused (no expensive/paid model by accident).
ALLOWED_MODELS = {'gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-flash-latest'}
ALLOWED_MIME = {'image/jpeg', 'image/png', 'image/webp'}
MAX_IMAGE_B64 = 8 * 1024 * 1024   # ~6 MB picture
MAX_TEXT = 6000
MAX_SCHEMA_BYTES = 20_000
TIMEOUT_SECONDS = 25


def _bad(detail, status=400):
    return Response({'detail': detail}, status=status)


def _clean_parts(parts):
    """One text prompt + one picture, nothing else. Returns (clean_parts, error)."""
    if not isinstance(parts, list) or not 1 <= len(parts) <= 3:
        return None, 'parts must be a list of 1-3 items.'
    clean = []
    for part in parts:
        if not isinstance(part, dict):
            return None, 'Every part must be an object.'
        if set(part) == {'text'} and isinstance(part['text'], str):
            if len(part['text']) > MAX_TEXT:
                return None, 'The prompt is too long.'
            clean.append({'text': part['text']})
        elif set(part) == {'inline_data'} and isinstance(part['inline_data'], dict):
            data = part['inline_data']
            if data.get('mime_type') not in ALLOWED_MIME or not isinstance(data.get('data'), str):
                return None, 'The picture must be JPEG, PNG or WebP (base64).'
            if len(data['data']) > MAX_IMAGE_B64:
                return None, 'The picture is too large.'
            clean.append({'inline_data': {'mime_type': data['mime_type'], 'data': data['data']}})
        else:
            return None, 'Unsupported part.'
    return clean, None


class GeminiProxyView(APIView):
    permission_classes = [IsAdminUser]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'ai'

    def post(self, request):
        key = settings.GEMINI_API_KEY
        if not key:
            return _bad('AI is not set up on the server: put GEMINI_API_KEY into backend/.env and restart.', 501)
        body = request.data if isinstance(request.data, dict) else {}
        model = body.get('model')
        if model not in ALLOWED_MODELS:
            return _bad('Unknown model.')
        parts, error = _clean_parts(body.get('parts'))
        if error:
            return _bad(error)
        schema = body.get('schema')
        if not isinstance(schema, dict) or len(json.dumps(schema)) > MAX_SCHEMA_BYTES:
            return _bad('schema must be a JSON object (max 20 KB).')

        payload = json.dumps({
            'contents': [{'role': 'user', 'parts': parts}],
            'generationConfig': {'temperature': 0, 'maxOutputTokens': 4096, 'responseMimeType': 'application/json', 'responseSchema': schema},
        }).encode('utf-8')
        req = urllib.request.Request(
            GEMINI_URL.format(model=model), data=payload, method='POST',
            headers={'Content-Type': 'application/json', 'x-goog-api-key': key},
        )
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS) as response:
                return Response(json.loads(response.read().decode('utf-8')))
        except urllib.error.HTTPError as err:
            text = err.read().decode('utf-8', 'replace')[:200].replace(key, '***')
            return _bad(f'Gemini {err.code}: {text}', err.code if err.code in (400, 404, 429, 500, 503) else 502)
        except (urllib.error.URLError, TimeoutError, OSError):
            return _bad('Gemini 504: no answer from Google.', 504)
        except ValueError:
            return _bad('Gemini 502: the answer was not valid JSON', 502)
