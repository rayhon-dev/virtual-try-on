from django.urls import path

from .views import AvatarView, LoginView, LogoutView, MeView, ProfileView, RegisterView

urlpatterns = [
    path('me/', MeView.as_view(), name='me'),
    path('me/profile/', ProfileView.as_view(), name='profile'),
    path('me/avatar/', AvatarView.as_view(), name='avatar'),
    path('auth/login/', LoginView.as_view(), name='login'),
    path('auth/register/', RegisterView.as_view(), name='register'),
    path('auth/logout/', LogoutView.as_view(), name='logout'),
]
