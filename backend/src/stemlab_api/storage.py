"""Almacenamiento de objetos.

`Storage` es el contrato que implementará Google Cloud Storage en la Fase 5. La versión
local emite URLs firmadas propias, de modo que el cliente ya usa el flujo definitivo:
pedir URL, subir directamente y confirmar.
"""

import hashlib
import hmac
import shutil
import time
from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol
from urllib.parse import quote, urlencode
from uuid import uuid4

from .errors import Conflict, Forbidden, NotFound, TooLarge
from .models import SignedRequest


class Storage(Protocol):
    def sign_upload(self, key: str, size: int, ttl: int) -> SignedRequest: ...
    def sign_download(self, key: str, ttl: int) -> SignedRequest: ...
    def size(self, key: str) -> int | None: ...
    def read(self, key: str) -> bytes: ...
    def write(self, key: str, data: bytes) -> None: ...
    def delete_prefix(self, prefix: str) -> None: ...
    def local_copy(self, key: str): ...


class LocalStorage:
    ROUTE = "/v1/local-storage"

    def __init__(self, root: Path, secret: str):
        self._root = root.resolve()
        self._root.mkdir(parents=True, exist_ok=True)
        self._secret = secret.encode()

    # --- URLs firmadas ---

    def _signature(self, method: str, key: str, size: int, expires: int) -> str:
        message = f"{method}\n{key}\n{size}\n{expires}".encode()
        return hmac.new(self._secret, message, hashlib.sha256).hexdigest()

    def _sign(self, method: str, key: str, size: int, ttl: int) -> SignedRequest:
        expires = int(time.time()) + ttl
        signature = self._signature(method, key, size, expires)
        query = urlencode({"size": size, "expires": expires, "signature": signature})
        return SignedRequest(
            method=method,
            url=f"{self.ROUTE}/{quote(key)}?{query}",
            expires_at=datetime.fromtimestamp(expires, UTC),
        )

    def sign_upload(self, key: str, size: int, ttl: int) -> SignedRequest:
        return self._sign("PUT", key, size, ttl)

    def sign_download(self, key: str, ttl: int) -> SignedRequest:
        return self._sign("GET", key, 0, ttl)

    def verify(self, method: str, key: str, size: int, expires: int, signature: str) -> None:
        expected = self._signature(method, key, size, expires)
        if not hmac.compare_digest(expected.encode(), signature.encode()):
            raise Forbidden("El enlace no es válido.")
        if expires < time.time():
            raise Forbidden("El enlace ha caducado.", code="link_expired")

    # --- Objetos ---

    def path(self, key: str) -> Path:
        path = (self._root / key).resolve()
        if not path.is_relative_to(self._root) or path == self._root:
            raise Forbidden("Ruta de almacenamiento no válida.")
        return path

    async def receive(self, key: str, size: int, chunks: AsyncIterator[bytes]) -> None:
        """Escribe una carga sin superar el tamaño firmado ni reemplazar un objeto existente."""
        target = self.path(key)
        if target.exists():
            raise Conflict("Este archivo ya se subió.")
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_name(f"{target.name}.{uuid4().hex}.part")
        received = 0
        try:
            with partial.open("wb") as file:
                async for chunk in chunks:
                    received += len(chunk)
                    if received > size:
                        raise TooLarge("El archivo es mayor de lo declarado.")
                    file.write(chunk)
            try:
                target.hardlink_to(partial)  # Atómico: falla si otra carga llegó antes.
            except FileExistsError as error:
                raise Conflict("Este archivo ya se subió.") from error
        finally:
            partial.unlink(missing_ok=True)

    def size(self, key: str) -> int | None:
        path = self.path(key)
        return path.stat().st_size if path.is_file() else None

    def read(self, key: str) -> bytes:
        try:
            return self.path(key).read_bytes()
        except FileNotFoundError as error:
            raise NotFound("El archivo ya no existe.") from error

    def write(self, key: str, data: bytes) -> None:
        path = self.path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def delete_prefix(self, prefix: str) -> None:
        shutil.rmtree(self.path(prefix), ignore_errors=True)

    @contextmanager
    def local_copy(self, key: str) -> Iterator[Path]:
        """Ruta en disco del objeto. En la nube descargará a un temporal y lo borrará."""
        yield self.path(key)
