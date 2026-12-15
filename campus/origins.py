"""Exact browser origins, with an explicit private-network guest exception."""
from ipaddress import ip_address, ip_network
import re
from urllib.parse import urlsplit


PRIVATE_NETWORKS = tuple(ip_network(value) for value in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))


def campus_address(value):
    try:
        address = ip_address(value)
    except ValueError:
        return False
    return any(address in network for network in PRIVATE_NETWORKS)


def validate_origin(origin, *, campus_guest=False):
    uri = urlsplit(origin)
    if (not re.fullmatch(r"https?://[a-z0-9.-]+(:[0-9]+)?", origin)
            or not uri.hostname or uri.port == 0
            or (uri.scheme == "http" and uri.hostname not in ("127.0.0.1", "localhost")
                and not (campus_guest and campus_address(uri.hostname)))):
        raise ValueError("账号服务需要 HTTPS；校内 HTTP 仅可显式启用内网 IP 游客模式。")
    return uri


def canonical_origin(origin, *, campus_guest=False):
    uri = validate_origin(origin, campus_guest=campus_guest)
    port = uri.port
    suffix = "" if port is None or port == (443 if uri.scheme == "https" else 80) else f":{port}"
    return f"{uri.scheme}://{uri.hostname}{suffix}"
