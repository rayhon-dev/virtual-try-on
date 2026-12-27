from rest_framework.routers import DefaultRouter

from django.urls import path

from .ai_views import GeminiProxyView
from .views import GarmentViewSet

router = DefaultRouter(trailing_slash=True)
router.register('garments', GarmentViewSet, basename='garment')
urlpatterns = [path('ai/gemini/', GeminiProxyView.as_view(), name='ai-gemini')] + router.urls
