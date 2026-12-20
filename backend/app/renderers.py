from decimal import Decimal
import uuid
from django.utils.functional import Promise
from rest_framework.renderers import BaseRenderer, JSONRenderer

try:
    import orjson as _orjson
except ImportError:
    _orjson = None


def _orjson_default(obj):
    if isinstance(obj, Decimal):
        return float(obj)
    if isinstance(obj, uuid.UUID):
        return str(obj)
    if isinstance(obj, Promise):
        return str(obj)
    if isinstance(obj, set):
        return list(obj)
    raise TypeError(f"Object of type {type(obj).__name__} is not JSON serializable")


class OrjsonRenderer(JSONRenderer):
    """High-throughput JSON renderer backed by orjson with DRF fallback."""

    def render(self, data, accepted_media_type=None, renderer_context=None):
        if data is None:
            return b''
        if _orjson is None:
            return super().render(data, accepted_media_type, renderer_context)
        try:
            return _orjson.dumps(
                data,
                default=_orjson_default,
                option=_orjson.OPT_NON_STR_KEYS | _orjson.OPT_UTC_Z,
            )
        except TypeError:
            return super().render(data, accepted_media_type, renderer_context)


class ServerSentEventRenderer(BaseRenderer):
    """
    Renderer for Server-Sent Events (SSE) streaming responses.
    Allows Django REST Framework views to accept 'Accept: text/event-stream'
    without raising HTTP 406 Not Acceptable.
    """
    media_type = 'text/event-stream'
    format = 'txt'
    charset = 'utf-8'

    def render(self, data, accepted_media_type=None, renderer_context=None):
        if isinstance(data, (bytes, bytearray)):
            return data
        if isinstance(data, str):
            return data.encode(self.charset)
        return data
