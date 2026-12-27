"""
Serves the static frontend (dressing.html, js/, css/ ...) from the project folder, so the site and the API share ONE
origin: the session cookie just works and no CORS is needed.

Only a whitelist is served (never backend/, .git, db.sqlite3, .env). This is a convenience for local work (DEBUG):
in production a real web server (nginx, or WhiteNoise) should serve these files instead.
"""
from pathlib import Path

from django.conf import settings
from django.contrib.auth.views import redirect_to_login
from django.http import Http404
from django.urls import path, re_path
from django.views.static import serve

PAGES = {'index.html', 'dressing.html', 'login.html'}
STAFF_PAGES = {'admin.html'}  # the garment studio: admins only
STATIC_DIRS = ('js', 'css', 'lib', 'assets', 'data', 'docs')
DEV_ONLY_DIRS = ('tests', 'tools')  # test pages and helper tools: never served in production


def _page(request, name):
    if name in STAFF_PAGES:
        user = request.user
        if not (user.is_authenticated and user.is_staff):
            return redirect_to_login(request.get_full_path(), login_url='/login.html')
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
