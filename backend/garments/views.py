from django.db import transaction
from rest_framework import mixins, status, viewsets
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response

from .models import Garment
from .permissions import IsStaffOrReadOnly
from .serializers import GarmentWriteSerializer, apply_record, garment_to_json


class GarmentViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.DestroyModelMixin, viewsets.GenericViewSet):
    """
    GET    /api/garments/          published garments (admins also see hidden ones)
    GET    /api/garments/<id>/     one garment
    POST   /api/garments/          create (admin); 409 if the id already exists
    PUT    /api/garments/<id>/     create-or-replace (admin): what the studio's "Save" does
    DELETE /api/garments/<id>/     delete (admin)
    """

    lookup_field = 'slug'
    permission_classes = [IsStaffOrReadOnly]
    parser_classes = [MultiPartParser, FormParser, JSONParser]
    pagination_class = None  # the catalogue is small and the dressing room needs all of it

    def get_queryset(self):
        qs = Garment.objects.all()
        user = self.request.user
        return qs if (user.is_authenticated and user.is_staff) else qs.filter(is_published=True)

    @property
    def _admin(self):
        return bool(self.request.user.is_authenticated and self.request.user.is_staff)

    def list(self, request, *args, **kwargs):
        return Response([garment_to_json(g, self._admin) for g in self.get_queryset()])

    def retrieve(self, request, *args, **kwargs):
        return Response(garment_to_json(self.get_object(), self._admin))

    def _read_input(self, request):
        ser = GarmentWriteSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        return ser.validated_data

    def create(self, request, *args, **kwargs):
        data = self._read_input(request)
        slug = data['record']['id']
        if Garment.objects.filter(slug=slug).exists():
            return Response({'detail': f'A garment with id "{slug}" already exists. Use PUT to replace it.'}, status=status.HTTP_409_CONFLICT)
        garment = apply_record(Garment(created_by=request.user), data['record'], data.get('image'))
        garment.save()
        return Response(garment_to_json(garment, True), status=status.HTTP_201_CREATED)

    def update(self, request, slug=None, *args, **kwargs):
        data = self._read_input(request)
        if data['record']['id'] != slug:
            return Response({'record': ['"id" in the record must equal the id in the URL.']}, status=status.HTTP_400_BAD_REQUEST)
        with transaction.atomic():
            garment = Garment.objects.select_for_update().filter(slug=slug).first()
            created = garment is None
            if created:
                garment = Garment(created_by=request.user)
            apply_record(garment, data['record'], data.get('image'))
            garment.save()
        return Response(garment_to_json(garment, True), status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)
