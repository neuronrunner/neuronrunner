"""
Legacy TagViewSet compatibility adapter.
"""
from django.db.models import Q
from django.shortcuts import get_object_or_404
from rest_framework import permissions, status, viewsets
from rest_framework.response import Response

from model.models import Model
from model.serializers import ModelSerializer
from sandbox.services.provider_keys import BYOS_PROVIDERS

from .permissions import IsAuthorOrReadOnly


class TagViewSet(viewsets.ViewSet):
    permission_classes = [permissions.IsAuthenticatedOrReadOnly, IsAuthorOrReadOnly]

    def _get_visible_queryset(self, request):
        user = request.user
        if user.is_authenticated:
            return Model.objects.filter(
                Q(is_public=True)
                | Q(author=user)
                | (Q(workspace__memberships__user=user) & ~Q(provider_name__in=BYOS_PROVIDERS))
            ).distinct()
        return Model.objects.filter(is_public=True)

    def _get_visible_model(self, request, model_name):
        return get_object_or_404(self._get_visible_queryset(request), name=model_name)

    def list(self, request, model_name=None):
        model = self._get_visible_model(request, model_name)
        data = ModelSerializer(model, context={'request': request}).data
        return Response([data])

    def create(self, request, model_name=None):
        model = self._get_visible_model(request, model_name)
        self.check_object_permissions(request, model)
        serializer = ModelSerializer(model, data=request.data, partial=True, context={'request': request})
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data, status=status.HTTP_201_CREATED)

    def retrieve(self, request, model_name=None, name=None):
        model = self._get_visible_model(request, model_name)
        return Response(ModelSerializer(model, context={'request': request}).data)

    def partial_update(self, request, model_name=None, name=None):
        model = self._get_visible_model(request, model_name)
        self.check_object_permissions(request, model)
        serializer = ModelSerializer(model, data=request.data, partial=True, context={'request': request})
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

    def destroy(self, request, model_name=None, name=None):
        model = self._get_visible_model(request, model_name)
        self.check_object_permissions(request, model)
        return Response(status=status.HTTP_204_NO_CONTENT)

    def reorder(self, request, model_name=None):
        model = self._get_visible_model(request, model_name)
        self.check_object_permissions(request, model)
        return Response({"status": "ok"})

    def remove_file(self, request, model_name=None, name=None):
        model = self._get_visible_model(request, model_name)
        self.check_object_permissions(request, model)
        return Response({"status": "ok"})

    def move_up(self, request, model_name=None, name=None):
        model = self._get_visible_model(request, model_name)
        self.check_object_permissions(request, model)
        return Response({"status": "ok"})

    def move_down(self, request, model_name=None, name=None):
        model = self._get_visible_model(request, model_name)
        self.check_object_permissions(request, model)
        return Response({"status": "ok"})

    def download(self, request, model_name=None, name=None):
        model = self._get_visible_model(request, model_name)
        return Response({"storage_path": model.storage_path})

    def test_model(self, request, model_name=None, name=None):
        model = self._get_visible_model(request, model_name)
        self.check_object_permissions(request, model)
        return Response({"status": "ok"})
