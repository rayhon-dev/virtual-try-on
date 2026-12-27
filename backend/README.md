# FitCheck backend (Django)

Stores users, profiles (avatar, measurements) and the garment catalogue; serves the admin panel. The dressing room and the
garment studio stay in the browser (`../dressing.html`, `../admin.html`).

## First run (local)

```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env            # then edit .env (secret key, Gemini key); it is git-ignored
python manage.py migrate
python manage.py createsuperuser   # your admin login (type the password yourself)
python manage.py runserver 8000
```

Admin panel: http://localhost:8000/admin/ (garments, users and profiles).

## Tests

```bash
python manage.py test
```

## Layout

- `config/` settings, urls. Secrets come from `.env` (see `.env.example`), never from the code.
- `accounts/` `Profile` (height, measurements, avatar picture) created automatically for every user.
- `garments/` `Garment` (searchable columns + the full browser record in `data`), admin with size table and publish/unpublish.
