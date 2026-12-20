"""ASGI config for NeuronRunner."""

import os
import re

from django.core.asgi import get_asgi_application

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'app.settings')

django_asgi_app = get_asgi_application()

from channels.auth import AuthMiddlewareStack
from channels.routing import ProtocolTypeRouter, URLRouter
from channels.security.websocket import OriginValidator
from django.conf import settings

import sandbox.routing


class RegexOriginValidator(OriginValidator):
    """Extends Channels' OriginValidator to also allow CORS_ALLOWED_ORIGIN_REGEXES (e.g. desktop loopback ports)."""

    def __init__(self, application, allowed_origins, allowed_origin_regexes=()):
        super().__init__(application, allowed_origins)
        self.allowed_origin_regexes = [re.compile(pattern) for pattern in allowed_origin_regexes]

    def valid_origin(self, parsed_origin):
        if super().valid_origin(parsed_origin):
            return True
        if parsed_origin is None:
            return False
        origin = f"{parsed_origin.scheme}://{parsed_origin.netloc}"
        return any(regex.match(origin) for regex in self.allowed_origin_regexes)


websocket_allowed_origins = list(settings.CORS_ALLOWED_ORIGINS)
if settings.DEBUG or settings.CORS_ALLOW_ALL_ORIGINS:
    if "*" not in websocket_allowed_origins:
        websocket_allowed_origins.append("*")

application = ProtocolTypeRouter({
    "http": django_asgi_app,
    "websocket": RegexOriginValidator(
        AuthMiddlewareStack(
            URLRouter(sandbox.routing.websocket_urlpatterns)
        ),
        websocket_allowed_origins,
        getattr(settings, "CORS_ALLOWED_ORIGIN_REGEXES", []),
    ),
})
