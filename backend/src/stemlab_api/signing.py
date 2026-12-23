"""Enlaces temporales firmados. La firma es la autorización: valen para quien los tenga."""

import hashlib
import hmac
import json
import time
from datetime import UTC, datetime
from urllib.parse import quote, urlencode

from .errors import Forbidden
from .models import SignedRequest


class UrlSigner:
    def __init__(self, secret: str):
        self._secret = secret.encode()

    def _signature(self, method: str, path: str, params: dict[str, str]) -> str:
        message = json.dumps([method, path, sorted(params.items())]).encode()
        return hmac.new(self._secret, message, hashlib.sha256).hexdigest()

    def sign(self, method: str, path: str, ttl: int, params: dict[str, str]) -> SignedRequest:
        expires = int(time.time()) + ttl
        params = {**params, "expires": str(expires)}
        query = urlencode({**params, "signature": self._signature(method, path, params)})
        return SignedRequest(
            method=method,
            url=f"{quote(path)}?{query}",
            expires_at=datetime.fromtimestamp(expires, UTC),
        )

    def verify(self, method: str, path: str, query: dict[str, str]) -> dict[str, str]:
        """Devuelve los parámetros firmados. Cualquier cambio en la URL invalida la firma."""
        params = {name: value for name, value in query.items() if name != "signature"}
        expected = self._signature(method, path, params)
        if not hmac.compare_digest(expected.encode(), query.get("signature", "").encode()):
            raise Forbidden("El enlace no es válido.")
        if int(params["expires"]) < time.time():
            raise Forbidden("El enlace ha caducado.", code="link_expired")
        return params
