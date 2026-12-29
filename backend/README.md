# FitCheck backend (Django + Django REST Framework)

One Django server does everything: it serves the static frontend (`../dressing.html`, `../admin.html`, `../login.html`, `js/`, `css/`...),
the JSON API under `/api/`, and the Django admin panel under `/admin/`. One origin means no CORS and plain session cookies.

## First run (local)

```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env               # then edit .env yourself (secret key, Gemini key); it is git-ignored
python manage.py migrate
python manage.py createsuperuser   # your admin login (type the password yourself)
python manage.py runserver 8000
```

Open http://localhost:8000/ (dressing room), http://localhost:8000/admin.html (garment studio, staff only),
http://localhost:8000/admin/ (Django admin: garments, users, profiles).

`.env` settings (see `.env.example`): `DJANGO_SECRET_KEY`, `DJANGO_DEBUG`, `DJANGO_ALLOWED_HOSTS`, `GEMINI_API_KEY`
(free key, server side only), `AVATAR_AI_ENABLED` (0 = users make the avatar by hand in the Gemini app and upload it).
Optional: `DATABASE_PATH`, `PRIVATE_MEDIA_ROOT` (point a throwaway test server at its own data).

## Who can do what

| | guest | logged-in user | staff |
|---|---|---|---|
| Dressing room, demo models, catalogue | yes | yes | yes |
| Own profile: gender, measurements, avatar picture | no | yes | yes |
| Add / edit / delete garments (`admin.html`) | no | no | yes |
| Gemini proxy (AI auto-fill in `admin.html`) | no | no | yes |

## API (all JSON, session cookie + `X-CSRFToken` header on writes)

| Endpoint | Purpose |
|---|---|
| `GET /api/me/` | who is logged in, `features.avatarAi`; also sets the CSRF cookie |
| `POST /api/auth/register/`, `/login/`, `/logout/` | accounts (rate limit 20/min) |
| `GET/PATCH /api/me/profile/` | gender, measurements (+ `measurementsMeta`: source manual/photo, confidence) |
| `GET/PUT/DELETE /api/me/avatar/` | the user's avatar picture. Stored in `private_media/` (never public), returned only to its owner. PUT is multipart `image` + optional `meta` JSON, re-encoded to a clean PNG (30/hour) |
| `GET /api/garments/` (+ POST/PUT/DELETE for staff) | the catalogue |
| `POST /api/ai/gemini/` | staff only, 100/hour per user: forwards `{model, parts, schema}` to Google with the key from `.env`. Model allow-list, size limits |

The user's own photo never reaches the server. Only the ready avatar picture (made by hand in the Gemini app) and numbers are saved.

## Tests

```bash
python manage.py test
```

Google is never called in tests (`urlopen` is mocked).

## Layout

- `config/` settings, urls, `frontend.py` (serves the static site, no-cache). Secrets come from `.env`, never from the code.
- `accounts/` `Profile` (gender, height, measurements, avatar), auth and profile/avatar endpoints, validators.
- `garments/` `Garment` (searchable columns + the full browser record in `data`), catalogue API, Gemini proxy (`ai_views.py`),
  `import_catalog` command (loads an old `catalog-export.json`; the browser export page was removed).
  `export_catalog` writes garments to `backend/seed/` (record + picture), `seed_demo` loads that folder (4 demo garments); both are tested in `garments/tests_seed.py`.

## Not done yet / for deployment

- `DJANGO_DEBUG=0`, a real `DJANGO_SECRET_KEY`, HTTPS (cookies are then `Secure`), `ALLOWED_HOSTS`, a real web server
  (gunicorn + nginx or similar) and static/media serving; SQLite -> PostgreSQL if needed.
- Per-user rate limits use Django's default in-process cache: with several workers use Redis/Memcached.
