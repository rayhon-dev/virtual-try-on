from django.conf import settings
from django.contrib.auth import authenticate, get_user_model, login, logout
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.core.files.base import ContentFile
from django.db import IntegrityError, transaction
from django.http import FileResponse
from django.utils import timezone
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import ensure_csrf_cookie
from rest_framework import status
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from garments.validators import validate_image

from .validators import (GENDERS, clean_avatar_meta, clean_measurements, clean_measurements_meta, normalise_avatar)

User = get_user_model()
USERNAME_MAX = 30


def user_json(user):
    # avatarAi: may the browser create avatars with the Gemini image API (a paid feature)? Off: the user makes the avatar by hand.
    features = {'avatarAi': settings.AVATAR_AI_ENABLED}
    if not user.is_authenticated:
        return {'authenticated': False, 'features': features}
    return {'authenticated': True, 'username': user.get_username(), 'isStaff': user.is_staff, 'features': features}


@method_decorator(ensure_csrf_cookie, name='dispatch')
class MeView(APIView):
    """Who am I? Also sets the CSRF cookie that the browser must echo in the X-CSRFToken header on writes."""

    permission_classes = [AllowAny]

    def get(self, request):
        return Response(user_json(request.user))


class AuthThrottledView(APIView):
    """Login/registration are rate-limited per IP (see REST_FRAMEWORK['DEFAULT_THROTTLE_RATES']['auth'])."""

    permission_classes = [AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'auth'


class LoginView(AuthThrottledView):
    def post(self, request):
        username = str(request.data.get('username', '')).strip()
        password = str(request.data.get('password', ''))
        user = authenticate(request, username=username, password=password)
        if user is None:  # same message for "no such user" and "wrong password" on purpose
            return Response({'detail': 'Wrong username or password.'}, status=status.HTTP_400_BAD_REQUEST)
        login(request, user)
        return Response(user_json(user))


class RegisterView(AuthThrottledView):
    def post(self, request):
        username = str(request.data.get('username', '')).strip()
        password = str(request.data.get('password', ''))
        if not 3 <= len(username) <= USERNAME_MAX or not all(c.isalnum() or c in '._-' for c in username):
            return Response({'detail': f'Username: 3-{USERNAME_MAX} characters, letters, digits and . _ - only.'}, status=status.HTTP_400_BAD_REQUEST)
        candidate = User(username=username)
        try:
            validate_password(password, candidate)
        except ValidationError as exc:
            return Response({'detail': ' '.join(exc.messages)}, status=status.HTTP_400_BAD_REQUEST)
        if User.objects.filter(username__iexact=username).exists():
            return Response({'detail': 'This username is taken.'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            user = User.objects.create_user(username=username, password=password)
        except IntegrityError:  # two people registering the same name at the same moment
            return Response({'detail': 'This username is taken.'}, status=status.HTTP_400_BAD_REQUEST)
        login(request, user)
        return Response(user_json(user), status=status.HTTP_201_CREATED)


class LogoutView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        logout(request)
        return Response(user_json(request.user))


# ---------------------------------------------------------------- profile (the logged-in user's own data)

def profile_json(profile):
    measurements = dict(profile.measurements)
    if profile.height_cm is not None:
        measurements['height'] = profile.height_cm
    avatar = None
    if profile.avatar:
        stamp = int(profile.avatar_updated_at.timestamp()) if profile.avatar_updated_at else 0
        avatar = {'url': f'/api/me/avatar/?v={stamp}', 'meta': profile.avatar_meta,
                  'updatedAt': profile.avatar_updated_at.isoformat() if profile.avatar_updated_at else None}
    return {'gender': profile.gender, 'measurements': measurements, 'measurementsMeta': profile.measurements_meta, 'avatar': avatar}


class ProfileView(APIView):
    """GET: my profile. PATCH: change some of it (only the fields that are sent; a measurement sent as null is removed)."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(profile_json(request.user.profile))

    @transaction.atomic
    def patch(self, request):
        profile = request.user.profile
        data = request.data
        try:
            if 'gender' in data:
                if data['gender'] not in (*GENDERS, ''):
                    raise ValidationError('"gender" must be "male", "female" or empty.')
                profile.gender = data['gender']
            if 'measurements' in data:
                changes = clean_measurements(data['measurements'])
                height_sent = 'height' in changes
                if 'height' in changes:
                    profile.height_cm = changes.pop('height')
                merged = dict(profile.measurements)
                for key, number in changes.items():
                    if number is None:
                        merged.pop(key, None)
                    else:
                        merged[key] = number
                profile.measurements = merged
                meta = dict(profile.measurements_meta)
                meta['updatedAt'] = timezone.now().isoformat()
                if 'measurementsMeta' not in data:
                    # typed by hand: those values are no longer an estimate from photos, so their confidence is dropped
                    meta['source'] = 'manual'
                    meta['confidence'] = {k: v for k, v in meta.get('confidence', {}).items() if k not in changes and not (k == 'height' and height_sent)}
                profile.measurements_meta = meta
            if 'measurementsMeta' in data:
                profile.measurements_meta = {**profile.measurements_meta, **clean_measurements_meta(data['measurementsMeta'])}
        except ValidationError as exc:
            return Response({'detail': ' '.join(exc.messages)}, status=status.HTTP_400_BAD_REQUEST)
        profile.save()
        return Response(profile_json(profile))


class AvatarView(APIView):
    """The user's ready avatar picture. Private: only its owner can read it (there is no public /media/ URL for it).

    PUT (multipart: `image`, optional `meta` = JSON from the browser) replaces it, DELETE removes it. The original photo of the
    person is never sent here: the avatar is made by hand in the Gemini chat and uploaded ready.
    """

    permission_classes = [IsAuthenticated]

    throttle_scope = 'avatar'   # read by ScopedRateThrottle

    def get_throttles(self):
        # uploads are heavy and limited per user; reading the picture is not limited
        return [ScopedRateThrottle()] if self.request.method == 'PUT' else []

    def get(self, request):
        profile = request.user.profile
        if not profile.avatar:
            return Response({'detail': 'No avatar yet.'}, status=status.HTTP_404_NOT_FOUND)
        response = FileResponse(profile.avatar.open('rb'), content_type='image/png')
        response['Cache-Control'] = 'private, max-age=3600'   # the URL carries ?v=<upload time>, so a new upload busts it
        return response

    @transaction.atomic
    def put(self, request):
        upload = request.FILES.get('image')
        if upload is None:
            return Response({'detail': 'Send the picture in the "image" field.'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            validate_image(upload)
            png = normalise_avatar(upload)
            meta = clean_avatar_meta(request.data.get('meta'))
        except ValidationError as exc:
            return Response({'detail': ' '.join(exc.messages)}, status=status.HTTP_400_BAD_REQUEST)
        profile = request.user.profile
        if profile.avatar:
            profile.avatar.delete(save=False)
        profile.avatar.save('avatar.png', ContentFile(png), save=False)
        profile.avatar_meta = meta
        profile.avatar_updated_at = timezone.now()
        profile.save()
        return Response(profile_json(profile))

    @transaction.atomic
    def delete(self, request):
        profile = request.user.profile
        if profile.avatar:
            profile.avatar.delete(save=False)
        profile.avatar = None
        profile.avatar_meta = {}
        profile.avatar_updated_at = None
        profile.save()
        return Response(profile_json(profile))
