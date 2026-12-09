"""Validate remote MCP endpoints before the backend makes outbound requests."""
import ipaddress
import socket
from urllib.parse import urlsplit

from django.conf import settings


FORBIDDEN_MCP_HOSTS = {
    "localhost",
    "metadata.google.internal",
    "instance-data",
}


class UnsafeMCPURL(ValueError):
    """Raised when a remote MCP URL could reach a non-public destination."""


def _is_blocked_ip(address: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """Return True if the IP (or IPv4-mapped IPv6) is non-public or otherwise restricted."""
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return (
        not address.is_global
        or address.is_private
        or address.is_loopback
        or address.is_link_local
        or address.is_multicast
        or address.is_reserved
        or address.is_unspecified
    )


def validate_mcp_url(url):
    """Require a public HTTPS endpoint unless private URLs are explicitly allowed."""
    if not getattr(settings, "MCP_URL_VALIDATION_ENABLED", True):
        return url
    if not isinstance(url, str) or not url.strip():
        raise UnsafeMCPURL("Enter a valid public HTTPS MCP server URL.")
    try:
        parsed = urlsplit(url)
        if any(char in url for char in "{}<>"):
            raise UnsafeMCPURL("Replace placeholders in the MCP server URL before connecting.")
        if (
            parsed.scheme.lower() != "https"
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or "@" in (parsed.netloc or "")
            or parsed.fragment
            or parsed.port not in (None, 443)
        ):
            raise UnsafeMCPURL("MCP servers must use a public HTTPS URL with no credentials, fragment, or custom port.")
    except UnsafeMCPURL:
        raise
    except (TypeError, ValueError):
        raise UnsafeMCPURL("Enter a valid public HTTPS MCP server URL.") from None

    if getattr(settings, "MCP_ALLOW_PRIVATE_URLS", False):
        return url

    hostname = parsed.hostname.lower().strip(". ")
    if (
        hostname in FORBIDDEN_MCP_HOSTS
        or hostname.endswith(".localhost")
        or hostname.endswith(".internal")
    ):
        raise UnsafeMCPURL("The MCP server must resolve to a public internet address.")

    # Direct IP literal check before DNS resolution
    try:
        literal_ip = ipaddress.ip_address(hostname)
    except ValueError:
        literal_ip = None
    if literal_ip is not None and _is_blocked_ip(literal_ip):
        raise UnsafeMCPURL("The MCP server must resolve to a public internet address.")

    try:
        addresses = socket.getaddrinfo(
            parsed.hostname,
            parsed.port or 443,
            family=socket.AF_UNSPEC,
            type=socket.SOCK_STREAM,
        )
    except (OSError, ValueError):
        raise UnsafeMCPURL("The MCP server hostname could not be resolved.") from None
    if not addresses:
        raise UnsafeMCPURL("The MCP server hostname could not be resolved.")
    for _, _, _, _, sockaddr in addresses:
        try:
            raw_ip = str(sockaddr[0]).split("%", 1)[0]
            address = ipaddress.ip_address(raw_ip)
        except (ValueError, IndexError):
            raise UnsafeMCPURL("The MCP server hostname resolved to an invalid address.") from None
        if _is_blocked_ip(address):
            raise UnsafeMCPURL("The MCP server must resolve to a public internet address.")
    return url
