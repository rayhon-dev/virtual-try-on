"""
Serves the static frontend (dressing.html, js/, css/ ...) from the project folder, so the site and the API share ONE
origin: the session cookie just works and no CORS is needed.

Only a whitelist is served (never backend/, .git, db.sqlite3, .env). This is a convenience for local work (DEBUG):
in production a real web server (nginx, or WhiteNoise) should serve these files instead.
"""
from pathlib import Path

from django.conf import settings
from django.contrib.auth.views import redirect_to_login
from django.http import Http404, HttpResponse
from django.urls import path, re_path
from django.views.static import serve

PAGES = {'index.html', 'dressing.html', 'login.html', 'profile.html'}
STAFF_PAGES = {'admin.html'}  # the garment studio: admins only
STATIC_DIRS = ('js', 'css', 'lib', 'assets', 'data', 'docs')
DEV_ONLY_DIRS = ('tests', 'tools')  # test pages and helper tools: never served in production


NOT_ADMIN_PAGE = '''<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Admins only - FitCheck</title><link rel="stylesheet" href="/css/base.css"><link rel="stylesheet" href="/css/pages.css"></head>
<body><main class="card" style="max-width:420px;margin:10vh auto;padding:24px;">
<h1 style="margin-top:0"><b>Fit</b>Check</h1><h2>Admins only</h2>
<p>The garment studio is for administrators. You are logged in as an ordinary user.</p>
<p>To open it, log out and log in again with an administrator account.</p>
<p style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn btn-primary" href="/dressing.html">Back to the dressing room</a>
<a class="btn btn-ghost" href="/login.html?as=admin&amp;next=/admin.html">Log in as administrator</a></p>
</main></body></html>'''


def _page(request, name):
    if name in STAFF_PAGES:
        user = request.user
        if not user.is_authenticated:
            return redirect_to_login(request.get_full_path(), login_url='/login.html')
        if not user.is_staff:
            # Logged in, but as an ordinary user: do NOT send them to the login page (it would bounce them back here forever).
            return HttpResponse(NOT_ADMIN_PAGE, status=403)
    elif name not in PAGES:
        raise Http404
    response = serve(request, name, document_root=Path(settings.FRONTEND_DIR))
    response['Cache-Control'] = 'no-cache'
    return response


def page_view(request, name):
    return _page(request, name)


def home(request):
    return _page(request, 'dressing.html')


urlpatterns = [
    path('', home),
    re_path(r'^(?P<name>[\w-]+\.html)$', page_view),
]


def static_view(request, path):
    parts = path.split('/')
    if '..' in parts or '.' in parts or '' in parts or '\\' in path:  # no tricks: the folder check below must see the real path
        raise Http404
    top = parts[0]
    if top not in STATIC_DIRS and not (settings.DEBUG and top in DEV_ONLY_DIRS):
        raise Http404
    response = serve(request, path, document_root=Path(settings.FRONTEND_DIR))
    response['Cache-Control'] = 'no-cache'  # always revalidate while developing, so edits show up on reload
    return response


urlpatterns += [re_path(r'^(?P<path>(?:%s)/.*)$' % '|'.join(STATIC_DIRS + DEV_ONLY_DIRS), static_view)]
